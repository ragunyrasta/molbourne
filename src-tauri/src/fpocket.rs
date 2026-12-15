//! Pocket detection with fpocket (https://github.com/Discngine/fpocket), which the user installs
//! separately. The frontend sends a structure as PDB text; it is written to a temporary folder,
//! fpocket runs there with fixed arguments, and each pocket comes back with fpocket's descriptors
//! and the serial numbers of the atoms lining it, which the frontend maps back to residues.

use std::{
    env, fs,
    io::ErrorKind,
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicU32, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

/// fpocket names its output after the input: `structure_out/structure_info.txt` and so on.
const INPUT_NAME: &str = "structure";

/// Folders where Homebrew puts fpocket. An app opened from the Finder gets a minimal PATH without them.
const EXTRA_DIRS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];

const NOT_FOUND: &str = "fpocket is not installed, or not in a folder the app searches. \
    On macOS, install it with Homebrew: brew install brewsci/bio/fpocket";

#[derive(Debug, PartialEq, Serialize)]
pub struct Pocket {
    /// fpocket's rank: 1 is the pocket with the best score.
    number: u32,
    /// Descriptors from `_info.txt` with fpocket's names, in its order, e.g. ("Druggability Score", 0.888).
    properties: Vec<(String, f64)>,
    /// Input serial numbers of the atoms that touch the pocket's alpha spheres.
    atoms: Vec<u32>,
}

/// Runs fpocket on a structure given as PDB text; returns its pockets, best first.
#[tauri::command]
pub async fn run_fpocket(pdb: String) -> Result<Vec<Pocket>, String> {
    // fpocket can take a while on large structures; keep it off the async runtime's threads.
    tauri::async_runtime::spawn_blocking(move || run(&pdb))
        .await
        .map_err(|e| format!("fpocket did not finish: {e}"))?
}

fn run(pdb: &str) -> Result<Vec<Pocket>, String> {
    let fpocket = find_fpocket().ok_or(NOT_FOUND)?;
    let dir = TempDir::new()?;
    let input = format!("{INPUT_NAME}.pdb");
    fs::write(dir.0.join(&input), pdb).map_err(|e| format!("Could not write fpocket's input: {e}"))?;
    let output = Command::new(&fpocket)
        .args(["-f", &input])
        .current_dir(&dir.0)
        .output()
        .map_err(|e| format!("Could not run {}: {e}", fpocket.display()))?;
    if !output.status.success() {
        return Err(failure_message(&output));
    }

    let out_dir = dir.0.join(format!("{INPUT_NAME}_out"));
    let info = match fs::read_to_string(out_dir.join(format!("{INPUT_NAME}_info.txt"))) {
        Ok(text) => text,
        // When it finds no pockets, fpocket exits successfully without writing any output.
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("Could not read fpocket's results: {e}")),
    };
    parse_info(&info)
        .into_iter()
        .map(|(number, properties)| {
            let path = out_dir.join("pockets").join(format!("pocket{number}_atm.pdb"));
            let text = fs::read_to_string(&path)
                .map_err(|e| format!("Could not read fpocket's atoms for pocket {number}: {e}"))?;
            Ok(Pocket { number, properties, atoms: atom_serials(&text) })
        })
        .collect()
}

fn find_fpocket() -> Option<PathBuf> {
    let name = if cfg!(windows) { "fpocket.exe" } else { "fpocket" };
    let path = env::var_os("PATH").map(|p| env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
    path.into_iter()
        .chain(EXTRA_DIRS.iter().map(PathBuf::from))
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn failure_message(output: &Output) -> String {
    let problems = problems(&[&output.stdout, &output.stderr]);
    if problems.is_empty() {
        format!("fpocket failed ({}).", output.status)
    } else {
        format!("fpocket failed: {}", problems.join(" "))
    }
}

/// fpocket reports problems as lines starting with "!", such as "! File 'structure.pdb' contains no
/// atoms...", often twice. Returns each one once.
fn problems<'a>(streams: &[&'a [u8]]) -> Vec<&'a str> {
    let mut problems = Vec::new();
    for stream in streams {
        for line in std::str::from_utf8(stream).unwrap_or_default().lines() {
            if let Some(problem) = line.trim().strip_prefix('!').map(str::trim) {
                if !problem.is_empty() && !problems.contains(&problem) {
                    problems.push(problem);
                }
            }
        }
    }
    problems
}

/// Reads `_info.txt`: a "Pocket N :" line for each pocket, then one "\tName : \tvalue" line per descriptor.
fn parse_info(text: &str) -> Vec<(u32, Vec<(String, f64)>)> {
    let mut pockets: Vec<(u32, Vec<(String, f64)>)> = Vec::new();
    for line in text.lines() {
        let header = line
            .strip_prefix("Pocket ")
            .and_then(|rest| rest.trim_end().strip_suffix(':'))
            .and_then(|number| number.trim().parse().ok());
        if let Some(number) = header {
            pockets.push((number, Vec::new()));
        } else if let (Some((name, value)), Some((_, properties))) = (line.split_once(':'), pockets.last_mut()) {
            if let Ok(value) = value.trim().parse() {
                properties.push((name.trim().to_string(), value));
            }
        }
    }
    pockets
}

/// Serial numbers (columns 7–11) of the ATOM and HETATM records in a `pocketN_atm.pdb` file.
fn atom_serials(pdb: &str) -> Vec<u32> {
    pdb.lines()
        .filter(|line| line.starts_with("ATOM") || line.starts_with("HETATM"))
        .filter_map(|line| line.get(6..11)?.trim().parse().ok())
        .collect()
}

/// A new, empty folder in the system's temporary folder, deleted with its contents when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Result<Self, String> {
        static COUNT: AtomicU32 = AtomicU32::new(0);
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        let name = format!("molbourne-fpocket-{}-{nanos}-{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
        let path = env::temp_dir().join(name);
        // create_dir, not create_dir_all: fail rather than reuse a folder that already exists.
        fs::create_dir(&path).map_err(|e| format!("Could not create a temporary folder for fpocket: {e}"))?;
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

    #[test]
    fn info_file_is_parsed_into_pockets_and_descriptors() {
        let text = "Pocket 1 :\n\
            \tScore : \t0.616\n\
            \tDruggability Score : \t0.888\n\
            \tMean alpha sphere radius :\t3.960\n\
            \tVolume score: \t 4.257\n\
            \tCent. of mass - Alpha Sphere max dist: \t19.423\n\
            \n\
            Pocket 2 :\n\
            \tScore : \t0.226\n\
            \tCharge score :\t -2\n";
        let pockets = parse_info(text);
        assert_eq!(pockets.len(), 2);
        assert_eq!(pockets[0].0, 1);
        assert_eq!(
            pockets[0].1,
            vec![
                ("Score".to_string(), 0.616),
                ("Druggability Score".to_string(), 0.888),
                ("Mean alpha sphere radius".to_string(), 3.96),
                ("Volume score".to_string(), 4.257),
                ("Cent. of mass - Alpha Sphere max dist".to_string(), 19.423),
            ]
        );
        assert_eq!(pockets[1], (2, vec![("Score".to_string(), 0.226), ("Charge score".to_string(), -2.0)]));
    }

    #[test]
    fn info_file_without_pockets_gives_none() {
        assert!(parse_info("").is_empty());
    }

    #[test]
    fn atom_serials_come_from_atom_and_hetatm_records_only() {
        let text = "HEADER Information about the pocket     1:\n\
            HEADER 0  - Pocket Score                      : 0.6163\n\
            ATOM    774  NE2 GLN A  97      11.260  23.235  25.627  0.73  2.19           N 0\n\
            ATOM      5    O GLN A  74      13.290  26.596  24.552  0.49  5.36           O 0\n\
            HETATM99999 FE   HEM A 154      13.120  21.046  27.648  0.00  0.00          FE 0\n\
            TER\n\
            END\n";
        assert_eq!(atom_serials(text), vec![774, 5, 99999]);
    }

    #[test]
    fn problems_are_the_lines_fpocket_marks_with_an_exclamation_mark() {
        let stdout = b"! File 'structure.pdb' contains no atoms...\n! File 'structure.pdb' contains no atoms...\n\
            ! Structure reading failed!\n***** POCKET HUNTING BEGINS *****\n";
        assert_eq!(
            problems(&[stdout, b"!\n"]),
            vec!["File 'structure.pdb' contains no atoms...", "Structure reading failed!"]
        );
        assert!(problems(&[b"***** POCKET HUNTING ENDS *****\n", b""]).is_empty());
    }

    /// Runs the installed fpocket on a small made-up structure; ignored because fpocket may be absent.
    #[test]
    #[ignore]
    fn fpocket_runs_on_a_structure_without_pockets() {
        let pdb = "ATOM      1  N   GLY A   1       0.000   0.000   0.000  1.00  0.00           N\n\
                   ATOM      2  CA  GLY A   1       1.458   0.000   0.000  1.00  0.00           C\n\
                   END\n";
        assert_eq!(run(pdb), Ok(Vec::new()));
    }
}
