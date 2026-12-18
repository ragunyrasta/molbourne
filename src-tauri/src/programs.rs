//! The command-line programs the user installs separately: fpocket, pdb2pqr and APBS. Settings can
//! save a path for each; without one, the program is looked for on PATH and in a few usual folders.
//! A path is accepted only if it names the program itself (`pdb2pqr`, `apbs.exe`, ...), so the
//! page can't make the app run anything else.

use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU32, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

pub struct Program {
    /// The key in settings.json and in the commands below.
    pub id: &'static str,
    /// As shown in messages.
    pub name: &'static str,
    /// File names accepted for the program, without `.exe`.
    file_names: &'static [&'static str],
}

pub const FPOCKET: Program = Program { id: "fpocket", name: "fpocket", file_names: &["fpocket"] };
/// pip installs pdb2pqr's command as both `pdb2pqr` and `pdb2pqr30`.
pub const PDB2PQR: Program = Program { id: "pdb2pqr", name: "pdb2pqr", file_names: &["pdb2pqr", "pdb2pqr30"] };
pub const APBS: Program = Program { id: "apbs", name: "APBS", file_names: &["apbs"] };

const PROGRAMS: [&Program; 3] = [&FPOCKET, &PDB2PQR, &APBS];

/// Searched after PATH: Homebrew's folders, because an app opened from the Finder gets a minimal
/// PATH without them. `~/.local/bin` (where pipx and `uv tool` put commands) is added at run time.
const EXTRA_DIRS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];

/// Where Settings is, for messages (src/platform.ts has the same wording for the page).
const SETTINGS: &str = if cfg!(target_os = "macos") { "Molbourne › Settings…" } else { "File › Settings…" };

fn program(id: &str) -> Result<&'static Program, String> {
    PROGRAMS.iter().copied().find(|p| p.id == id).ok_or_else(|| format!("Unknown program '{id}'"))
}

fn home(app: &AppHandle) -> Option<PathBuf> {
    app.path().home_dir().ok()
}

/// The program to run: the path saved in Settings, or else the first copy found on PATH or in the
/// usual folders. The error says how to fix it.
pub fn find(app: &AppHandle, program: &Program) -> Result<PathBuf, String> {
    if let Some(saved) = crate::ai::program_paths(app).remove(program.id) {
        let path = PathBuf::from(&saved);
        // Checked again, in case the file was removed or settings.json was edited by hand.
        return if path.is_file() && accepts(program, &path) {
            Ok(path)
        } else {
            Err(format!(
                "{} isn't at the path saved in {SETTINGS} ({saved}). Correct the path there, or clear it to search the usual folders.",
                program.name
            ))
        };
    }
    search(program, home(app).as_deref()).ok_or_else(|| {
        format!(
            "{} is not installed, or Molbourne can't find it. Install it (the README has directions), then set its path in {SETTINGS}.",
            program.name
        )
    })
}

/// The first copy of the program on PATH, in Homebrew's folders or in `~/.local/bin`.
pub(crate) fn search(program: &Program, home: Option<&Path>) -> Option<PathBuf> {
    let path = env::var_os("PATH").map(|p| env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
    path.into_iter()
        .chain(EXTRA_DIRS.iter().map(PathBuf::from))
        .chain(home.map(|h| h.join(".local").join("bin")))
        .find_map(|dir| in_folder(program, &dir))
}

/// The program's file directly inside `dir`, if it is there and can be run.
fn in_folder(program: &Program, dir: &Path) -> Option<PathBuf> {
    program
        .file_names
        .iter()
        .map(|name| dir.join(if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }))
        .find(|candidate| candidate.is_file() && is_executable(candidate))
}

/// Whether the file is named after the program (`pdb2pqr`, `pdb2pqr30`, or with `.exe` on Windows).
fn accepts(program: &Program, path: &Path) -> bool {
    let Some(file) = path.file_name().and_then(|f| f.to_str()) else { return false };
    program.file_names.iter().any(|name| {
        if cfg!(windows) {
            file.eq_ignore_ascii_case(&format!("{name}.exe"))
        } else {
            file == *name
        }
    })
}

#[cfg(unix)]
fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(_path: &Path) -> bool {
    true
}

/// Turns what was typed or picked in Settings into the program's path. Accepts the program file
/// itself, or a folder holding it: the folder it is in, or a virtual environment (whose programs are
/// in `bin`, or `Scripts` on Windows). A leading `~` means the home folder.
fn resolve(program: &Program, input: &str, home: Option<&Path>) -> Result<PathBuf, String> {
    let input = input.trim();
    let path = match (input.strip_prefix('~'), home) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
            home.join(rest.trim_start_matches(['/', '\\']))
        }
        _ => PathBuf::from(input),
    };
    if path.is_dir() {
        let sub = if cfg!(windows) { "Scripts" } else { "bin" };
        return in_folder(program, &path).or_else(|| in_folder(program, &path.join(sub))).ok_or_else(|| {
            format!("There is no {} program in {} or its {sub} folder.", program.name, path.display())
        });
    }
    if !path.is_file() {
        return Err(format!("{} doesn't exist.", path.display()));
    }
    if !accepts(program, &path) {
        let names = program
            .file_names
            .iter()
            .map(|n| if cfg!(windows) { format!("{n}.exe") } else { n.to_string() })
            .collect::<Vec<_>>()
            .join(" or ");
        return Err(format!("{} isn't {}: the program's file is called {names}.", path.display(), program.name));
    }
    if !is_executable(&path) {
        return Err(format!("{} can't be run (it isn't marked as executable).", path.display()));
    }
    Ok(path)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramStatus {
    id: &'static str,
    name: &'static str,
    /// The path saved in Settings, if any.
    saved: Option<String>,
    /// Whether the saved path still leads to the program.
    saved_exists: bool,
    /// The copy that would be used without a saved path, if there is one.
    found: Option<String>,
}

#[tauri::command]
pub fn get_program_paths(app: AppHandle) -> Vec<ProgramStatus> {
    let mut saved = crate::ai::program_paths(&app);
    let home = home(&app);
    PROGRAMS
        .iter()
        .map(|p| {
            let saved = saved.remove(p.id);
            ProgramStatus {
                id: p.id,
                name: p.name,
                saved_exists: saved.as_deref().is_some_and(|s| Path::new(s).is_file()),
                saved,
                found: search(p, home.as_deref()).map(|f| f.to_string_lossy().into_owned()),
            }
        })
        .collect()
}

/// Saves the programs' paths. An empty path clears the saved one; any other is checked first, and
/// nothing is saved if one of them is wrong.
#[tauri::command]
pub fn save_program_paths(app: AppHandle, paths: BTreeMap<String, String>) -> Result<(), String> {
    let home = home(&app);
    let mut resolved = BTreeMap::new();
    for (id, input) in &paths {
        let program = program(id)?;
        if !input.trim().is_empty() {
            let path = resolve(program, input, home.as_deref()).map_err(|e| format!("{}: {e}", program.name))?;
            resolved.insert(id.clone(), path.to_string_lossy().into_owned());
        }
    }
    crate::ai::set_program_paths(&app, resolved)
}

/// Shows an Open dialog for picking the program; returns its path, or None if cancelled.
#[tauri::command]
pub async fn choose_program(window: WebviewWindow, id: String) -> Result<Option<String>, String> {
    let program = program(&id)?;
    let Some(file) = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(format!("Choose {}", program.name))
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    let resolved = resolve(program, &path.to_string_lossy(), None)?;
    Ok(Some(resolved.to_string_lossy().into_owned()))
}

/// A new, empty folder in the system's temporary folder, deleted with its contents when dropped.
pub struct TempDir(pub PathBuf);

impl TempDir {
    pub fn new(purpose: &str) -> Result<Self, String> {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let name = format!("molbourne-{purpose}-{}-{nanos}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
        let path = env::temp_dir().join(name);
        // create_dir, not create_dir_all: fail rather than reuse a folder that already exists.
        fs::create_dir(&path).map_err(|e| format!("Could not create a temporary folder for {purpose}: {e}"))?;
        Ok(Self(path))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder holding executable files with the given names.
    fn folder_with(names: &[&str]) -> TempDir {
        let dir = TempDir::new("programs-test").unwrap();
        for name in names {
            let path = dir.0.join(name);
            fs::write(&path, "#!/bin/sh\n").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        dir
    }

    fn exe(name: &str) -> String {
        if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
    }

    #[test]
    fn only_files_named_after_the_program_are_accepted() {
        assert!(accepts(&PDB2PQR, Path::new(&exe("/venv/bin/pdb2pqr"))));
        assert!(accepts(&PDB2PQR, Path::new(&exe("/venv/bin/pdb2pqr30"))));
        assert!(!accepts(&PDB2PQR, Path::new(&exe("/bin/sh"))));
        assert!(!accepts(&APBS, Path::new(&exe("/usr/bin/apbs-helper"))));
    }

    #[test]
    fn a_program_file_resolves_to_itself() {
        let dir = folder_with(&[&exe("apbs")]);
        let file = dir.0.join(exe("apbs"));
        assert_eq!(resolve(&APBS, &format!("  {}  ", file.display()), None), Ok(file));
    }

    #[test]
    fn a_virtual_environment_resolves_to_the_program_in_its_bin_folder() {
        let venv = TempDir::new("programs-test").unwrap();
        let bin = venv.0.join(if cfg!(windows) { "Scripts" } else { "bin" });
        fs::create_dir(&bin).unwrap();
        let file = bin.join(exe("pdb2pqr30"));
        fs::write(&file, "").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(resolve(&PDB2PQR, &venv.0.to_string_lossy(), None), Ok(file.clone()));
        assert_eq!(resolve(&PDB2PQR, &bin.to_string_lossy(), None), Ok(file));
    }

    #[test]
    fn a_leading_tilde_means_the_home_folder() {
        let home = folder_with(&[&exe("fpocket")]);
        assert_eq!(resolve(&FPOCKET, &format!("~/{}", exe("fpocket")), Some(&home.0)), Ok(home.0.join(exe("fpocket"))));
        assert_eq!(resolve(&FPOCKET, "~", Some(&home.0)), Ok(home.0.join(exe("fpocket"))));
    }

    #[test]
    fn other_files_and_missing_paths_are_refused() {
        let dir = folder_with(&[&exe("python3")]);
        let wrong = resolve(&PDB2PQR, &dir.0.join(exe("python3")).to_string_lossy(), None).unwrap_err();
        assert!(wrong.contains("isn't pdb2pqr"), "{wrong}");
        let empty = resolve(&APBS, &dir.0.to_string_lossy(), None).unwrap_err();
        assert!(empty.contains("There is no APBS program"), "{empty}");
        let missing = resolve(&APBS, &dir.0.join("nothing-here").to_string_lossy(), None).unwrap_err();
        assert!(missing.contains("doesn't exist"), "{missing}");
    }

    #[cfg(unix)]
    #[test]
    fn files_that_cannot_be_run_are_refused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = folder_with(&["apbs"]);
        let file = dir.0.join("apbs");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(resolve(&APBS, &file.to_string_lossy(), None).unwrap_err().contains("can't be run"));
    }

    #[test]
    fn unknown_programs_are_refused() {
        assert!(program("pdb2pqr").is_ok());
        assert!(program("sh").is_err());
    }
}
