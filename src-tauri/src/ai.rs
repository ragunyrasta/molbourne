//! Assistant settings: the chosen provider and a model per provider (settings.json in the app
//! config directory), and API keys (the system credential store, falling back to environment
//! variables). The credential store is the macOS Keychain, Windows Credential Manager, or the
//! Secret Service on Linux; the code and settings file call them all "keychain".
//!
//! settings.json also holds the paths of the external programs set in Settings (programs.rs).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

use keyring::Entry;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Supported providers and the environment variable each falls back to.
/// Keep in sync with src/assistant/providers.ts.
const PROVIDERS: [(&str, &str); 3] = [
    ("gemini", "GEMINI_API_KEY"),
    ("claude", "ANTHROPIC_API_KEY"),
    ("openai", "OPENAI_API_KEY"),
];
const SETTINGS_FILE: &str = "settings.json";

/// The credential store as users know it on this platform, for error messages.
const KEY_STORE: &str = if cfg!(target_os = "macos") {
    "the Keychain"
} else if cfg!(windows) {
    "Windows Credential Manager"
} else {
    "the system keyring"
};

/// Bumped on every change so each window's assistant knows to start a fresh session.
static REVISION: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct StoredSettings {
    provider: Option<String>,
    models: BTreeMap<String, String>,
    /// Providers with a key in the credential store, so showing key status never reads the store.
    keychain_keys: BTreeSet<String>,
    /// Paths of external programs by id ("fpocket", "pdb2pqr", "apbs"), checked by programs.rs.
    program_paths: BTreeMap<String, String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    provider: Option<String>,
    models: BTreeMap<String, String>,
    /// "keychain", "environment" or "none" per provider.
    key_sources: BTreeMap<&'static str, &'static str>,
    revision: u64,
}

fn env_var(provider: &str) -> Result<&'static str, String> {
    PROVIDERS
        .iter()
        .find(|(id, _)| *id == provider)
        .map(|(_, var)| *var)
        .ok_or_else(|| format!("Unknown provider '{provider}'"))
}

fn env_key(var: &str) -> Option<String> {
    std::env::var(var).ok().filter(|key| !key.trim().is_empty())
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join(SETTINGS_FILE))
        .map_err(|e| format!("No settings directory: {e}"))
}

fn load(app: &AppHandle) -> StoredSettings {
    settings_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_default()
}

fn store(app: &AppHandle, settings: &StoredSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("Could not save {}: {e}", path.display()))?;
    REVISION.fetch_add(1, Ordering::Relaxed);
    Ok(())
}

fn keychain_entry(app: &AppHandle, provider: &str) -> Result<Entry, String> {
    Entry::new(&app.config().identifier, &format!("{provider}-api-key"))
        .map_err(|e| format!("Could not open {KEY_STORE}: {e}"))
}

/// The external programs' paths saved in Settings, by program id.
pub(crate) fn program_paths(app: &AppHandle) -> BTreeMap<String, String> {
    load(app).program_paths
}

/// Replaces the saved program paths; programs.rs checks them first.
pub(crate) fn set_program_paths(app: &AppHandle, paths: BTreeMap<String, String>) -> Result<(), String> {
    let mut settings = load(app);
    settings.program_paths = paths;
    store(app, &settings)
}

#[tauri::command]
pub fn get_ai_config(app: AppHandle) -> AiConfig {
    let settings = load(&app);
    let key_sources = PROVIDERS
        .iter()
        .map(|(id, var)| {
            let source = if settings.keychain_keys.contains(*id) {
                "keychain"
            } else if env_key(var).is_some() {
                "environment"
            } else {
                "none"
            };
            (*id, source)
        })
        .collect();
    AiConfig {
        provider: settings.provider,
        models: settings.models,
        key_sources,
        revision: REVISION.load(Ordering::Relaxed),
    }
}

#[tauri::command]
pub fn save_ai_settings(app: AppHandle, provider: String, models: BTreeMap<String, String>) -> Result<(), String> {
    env_var(&provider)?;
    for id in models.keys() {
        env_var(id)?;
    }
    let mut settings = load(&app);
    settings.provider = Some(provider);
    settings.models = models
        .into_iter()
        .map(|(id, model)| (id, model.trim().to_string()))
        .filter(|(_, model)| !model.is_empty())
        .collect();
    store(&app, &settings)
}

/// Saves the provider's key in the credential store, or removes it when `key` is empty or missing.
#[tauri::command]
pub fn set_api_key(app: AppHandle, provider: String, key: Option<String>) -> Result<(), String> {
    env_var(&provider)?;
    let entry = keychain_entry(&app, &provider)?;
    let mut settings = load(&app);
    match key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty()) {
        Some(key) => {
            entry
                .set_password(&key)
                .map_err(|e| format!("Could not save the key in {KEY_STORE}: {e}"))?;
            settings.keychain_keys.insert(provider);
        }
        None => {
            match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => {}
                Err(e) => return Err(format!("Could not remove the key from {KEY_STORE}: {e}")),
            }
            settings.keychain_keys.remove(&provider);
        }
    }
    store(&app, &settings)
}

/// The provider's API key: the copy saved in Settings, else the environment variable.
/// Async so a credential-store prompt (e.g. macOS asking to allow Keychain access) doesn't block the main thread.
#[tauri::command]
pub async fn get_api_key(app: AppHandle, provider: String) -> Result<Option<String>, String> {
    let var = env_var(&provider)?;
    if load(&app).keychain_keys.contains(&provider) {
        match keychain_entry(&app, &provider)?.get_password() {
            Ok(key) => return Ok(Some(key)),
            // Deleted outside the app (e.g. in Keychain Access): fall back to the environment.
            Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(format!("Could not read the {provider} key from {KEY_STORE}: {e}")),
        }
    }
    Ok(env_key(var))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_round_trip_and_tolerate_missing_fields() {
        let parsed: StoredSettings = serde_json::from_str(r#"{"provider":"claude"}"#).unwrap();
        assert_eq!(parsed.provider.as_deref(), Some("claude"));
        assert!(parsed.models.is_empty() && parsed.keychain_keys.is_empty() && parsed.program_paths.is_empty());

        let mut settings = StoredSettings::default();
        settings.models.insert("openai".into(), "gpt-6.1-sol".into());
        settings.keychain_keys.insert("openai".into());
        settings.program_paths.insert("apbs".into(), "/opt/homebrew/bin/apbs".into());
        let json = serde_json::to_string(&settings).unwrap();
        assert!(json.contains(r#""keychainKeys":["openai"]"#), "{json}");
        assert!(json.contains(r#""programPaths":{"apbs":"/opt/homebrew/bin/apbs"}"#), "{json}");
        let back: StoredSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.models.get("openai").map(String::as_str), Some("gpt-6.1-sol"));
        assert_eq!(back.program_paths.get("apbs").map(String::as_str), Some("/opt/homebrew/bin/apbs"));
    }

    #[test]
    fn only_known_providers_are_accepted() {
        assert_eq!(env_var("claude"), Ok("ANTHROPIC_API_KEY"));
        assert!(env_var("../etc").is_err());
    }

    /// Writes, reads and deletes a throwaway item in the login Keychain to prove the real
    /// backend (not a mock) is in use. Run with `cargo test -- --ignored`.
    #[test]
    #[ignore]
    fn keychain_round_trip() {
        let entry = Entry::new("com.ragubharadwaj.molstar-desktop.test", "probe-api-key").unwrap();
        entry.set_password("test-secret").unwrap();
        assert_eq!(entry.get_password().unwrap(), "test-secret");
        entry.delete_credential().unwrap();
        assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
    }
}
