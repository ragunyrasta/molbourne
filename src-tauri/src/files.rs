//! File access for the frontend: native Open/Save dialogs, reads and writes limited to files
//! the user chose in a dialog (or reopened from Open Recent), and the persisted recent-files list.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use percent_encoding::percent_decode_str;
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;

const MAX_RECENT: usize = 10;
const RECENT_STORE: &str = "recent-files.json";

#[derive(Default)]
pub struct FileAccess {
    /// Paths chosen in a dialog (or reopened) this session: the frontend may read and write these.
    granted: Mutex<HashSet<PathBuf>>,
    /// Open Recent entries, most recent first: the frontend may read these.
    recent: Mutex<Vec<PathBuf>>,
}

impl FileAccess {
    pub fn load(app: &AppHandle) -> Self {
        let recent = recent_store(app)
            .and_then(|store| fs::read_to_string(store).ok())
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        Self { granted: Mutex::default(), recent: Mutex::new(recent) }
    }

    pub fn recent(&self) -> Vec<PathBuf> {
        self.recent.lock().unwrap().clone()
    }

    fn grant(&self, path: &Path) {
        self.granted.lock().unwrap().insert(path.to_path_buf());
    }

    fn can_write(&self, path: &Path) -> bool {
        self.granted.lock().unwrap().contains(path)
    }

    fn can_read(&self, path: &Path) -> bool {
        self.can_write(path) || self.recent.lock().unwrap().iter().any(|p| p == path)
    }
}

fn recent_store(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(RECENT_STORE))
}

fn update_recent(app: &AppHandle, update: impl FnOnce(&mut Vec<PathBuf>)) {
    let recent = {
        let access = app.state::<FileAccess>();
        let mut recent = access.recent.lock().unwrap();
        update(&mut recent);
        recent.truncate(MAX_RECENT);
        recent.clone()
    };
    if let Some(store) = recent_store(app) {
        let saved = store
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|_| fs::write(&store, serde_json::to_string(&recent).unwrap_or_default()));
        if let Err(e) = saved {
            eprintln!("Could not save recent files to {}: {e}", store.display());
        }
    }
    crate::menu::refresh_recent(app);
}

pub fn clear_recent(app: &AppHandle) {
    update_recent(app, Vec::clear);
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Shows the Open dialog; returns the chosen paths, or none if cancelled.
#[tauri::command]
pub async fn open_dialog(window: WebviewWindow, extensions: Vec<String>) -> Result<Vec<String>, String> {
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let picked = window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Supported files", &extensions)
        .blocking_pick_files()
        .unwrap_or_default();
    let access = window.state::<FileAccess>();
    picked
        .into_iter()
        .map(|file| {
            let path = file.into_path().map_err(|e| e.to_string())?;
            access.grant(&path);
            Ok(path_string(&path))
        })
        .collect()
}

/// Shows the Save dialog; returns the chosen path, or None if cancelled.
#[tauri::command]
pub async fn save_dialog(
    window: WebviewWindow,
    default_name: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let extensions: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let Some(file) = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_file_name(default_name)
        .add_filter(filter_name, &extensions)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    window.state::<FileAccess>().grant(&path);
    Ok(Some(path_string(&path)))
}

#[tauri::command]
pub async fn read_file(app: AppHandle, path: String) -> Result<Response, String> {
    let path = PathBuf::from(path);
    let access = app.state::<FileAccess>();
    if !access.can_read(&path) {
        return Err(format!("Not permitted to read {}", path.display()));
    }
    // A reopened recent file can then be saved back to.
    access.grant(&path);
    fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("Could not read {}: {e}", path.display()))
}

/// Writes the raw request body to the percent-encoded path in the `path` header.
#[tauri::command]
pub async fn write_file(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|value| value.to_str().ok())
        .map(|value| PathBuf::from(percent_decode_str(value).decode_utf8_lossy().into_owned()))
        .ok_or("Missing path header")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw bytes".into());
    };
    if !app.state::<FileAccess>().can_write(&path) {
        return Err(format!("Not permitted to write {}", path.display()));
    }
    fs::write(&path, bytes).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

#[tauri::command]
pub fn add_recent(app: AppHandle, path: String) -> Result<(), String> {
    let path = PathBuf::from(path);
    if !app.state::<FileAccess>().can_read(&path) {
        return Err(format!("Not permitted to add {}", path.display()));
    }
    update_recent(&app, |recent| {
        recent.retain(|p| p != &path);
        recent.insert(0, path);
    });
    Ok(())
}
