//! Charges and electrostatics with programs the user installs separately: pdb2pqr
//! (https://github.com/Electrostatics/pdb2pqr), which adds hydrogens and assigns charges and radii,
//! with protonation states from PROPKA at a given pH, and APBS (https://github.com/Electrostatics/apbs),
//! which solves the Poisson–Boltzmann equation for the electrostatic potential around the result.
//! The frontend sends a structure as PDB text; both programs run in a temporary folder with fixed
//! arguments. APBS runs on the input file pdb2pqr writes, never on one from the page, because an
//! APBS input file can write files anywhere.

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
};

use serde::Serialize;
use tauri::AppHandle;

use crate::programs::{self, TempDir};

/// pdb2pqr's force fields, as its --ff option names them.
const FORCE_FIELDS: [&str; 6] = ["AMBER", "CHARMM", "PARSE", "TYL06", "PEOEPB", "SWANSON"];

const INPUT: &str = "structure.pdb";
const PQR: &str = "structure.pqr";
const APBS_INPUT: &str = "structure.in";

/// How many of pdb2pqr's warnings are passed on; the rest are counted.
const MAX_WARNINGS: usize = 20;

#[derive(Debug, Serialize)]
pub struct Charges {
    /// pdb2pqr's output: PDB-style atom records with each atom's charge and radius.
    pqr: String,
    warnings: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Electrostatics {
    pqr: String,
    /// APBS's potential map in OpenDX format, in units of kT/e.
    dx: String,
    warnings: Vec<String>,
}

/// Runs pdb2pqr on a structure given as PDB text.
#[tauri::command]
pub async fn run_pdb2pqr(app: AppHandle, pdb: String, force_field: String, ph: f64) -> Result<Charges, String> {
    let pdb2pqr = programs::find(&app, &programs::PDB2PQR)?;
    blocking(move || {
        let dir = TempDir::new("pdb2pqr")?;
        let warnings = prepare(&pdb2pqr, &dir.0, &pdb, &force_field, ph, false)?;
        Ok(Charges { pqr: read(&dir.0.join(PQR), "pdb2pqr's output")?, warnings })
    })
    .await
}

/// Runs pdb2pqr on a structure given as PDB text, then APBS on its output.
#[tauri::command]
pub async fn run_apbs(app: AppHandle, pdb: String, force_field: String, ph: f64) -> Result<Electrostatics, String> {
    // Both are looked up first, so a missing APBS is reported before pdb2pqr runs.
    let pdb2pqr = programs::find(&app, &programs::PDB2PQR)?;
    let apbs = programs::find(&app, &programs::APBS)?;
    blocking(move || {
        let dir = TempDir::new("apbs")?;
        let warnings = prepare(&pdb2pqr, &dir.0, &pdb, &force_field, ph, true)?;
        let input = read(&dir.0.join(APBS_INPUT), "the APBS input file pdb2pqr wrote")?;
        // pdb2pqr asks for a parallel calculation when one grid would need too much memory, and
        // that needs several APBS processes.
        if input.contains("mg-para") {
            return Err("The structure is too large for one APBS run. Pass a selection, such as one chain.".into());
        }
        let output = Command::new(&apbs)
            .arg(APBS_INPUT)
            .current_dir(&dir.0)
            .output()
            .map_err(|e| format!("Could not run {}: {e}", apbs.display()))?;
        if !output.status.success() {
            return Err(apbs_failure(&output));
        }
        Ok(Electrostatics {
            pqr: read(&dir.0.join(PQR), "pdb2pqr's output")?,
            dx: read(&potential_map(&dir.0)?, "APBS's potential map")?,
            warnings,
        })
    })
    .await
}

/// pdb2pqr and APBS can take minutes on large structures; keep them off the async runtime's threads.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| format!("The calculation did not finish: {e}"))?
}

/// Writes the structure to `dir` and runs pdb2pqr on it, which writes structure.pqr (and the APBS
/// input file, if asked). Returns pdb2pqr's warnings.
fn prepare(pdb2pqr: &Path, dir: &Path, pdb: &str, force_field: &str, ph: f64, apbs_input: bool) -> Result<Vec<String>, String> {
    let args = pdb2pqr_args(dir, force_field, ph, apbs_input)?;
    fs::write(dir.join(INPUT), pdb).map_err(|e| format!("Could not write pdb2pqr's input: {e}"))?;
    let output = Command::new(pdb2pqr)
        .args(&args)
        .current_dir(dir)
        .output()
        .map_err(|e| format!("Could not run {}: {e}", pdb2pqr.display()))?;
    if !output.status.success() {
        return Err(pdb2pqr_failure(&output));
    }
    Ok(warnings(&String::from_utf8_lossy(&output.stderr)))
}

/// pdb2pqr's arguments. Paths are absolute because pdb2pqr downloads an input it can't find from
/// the PDB, by its file name.
fn pdb2pqr_args(dir: &Path, force_field: &str, ph: f64, apbs_input: bool) -> Result<Vec<String>, String> {
    let force_field = force_field.trim().to_ascii_uppercase();
    if !FORCE_FIELDS.contains(&force_field.as_str()) {
        return Err(format!("Unknown force field '{force_field}'. Use one of: {}.", FORCE_FIELDS.join(", ")));
    }
    if !(0.0..=14.0).contains(&ph) {
        return Err(format!("The pH must be between 0 and 14, not {ph}."));
    }
    let path = |name: &str| dir.join(name).to_string_lossy().into_owned();
    let mut args = vec![
        "--log-level=WARNING".to_string(),
        format!("--ff={force_field}"),
        "--titration-state-method=propka".to_string(),
        format!("--with-ph={ph}"),
        "--keep-chain".to_string(),
        "--drop-water".to_string(),
    ];
    if apbs_input {
        args.push(format!("--apbs-input={}", path(APBS_INPUT)));
    }
    args.extend([path(INPUT), path(PQR)]);
    Ok(args)
}

/// pdb2pqr's warnings ("WARNING:..." lines on stderr), each once. A warning's indented
/// continuation lines are joined to it, and the notes about header lines it leaves out are dropped.
fn warnings(stderr: &str) -> Vec<String> {
    let mut warnings: Vec<String> = Vec::new();
    for line in stderr.lines() {
        let Some(text) = line.strip_prefix("WARNING:") else { continue };
        let (indented, text) = (text.starts_with(char::is_whitespace), text.trim());
        if text.is_empty() || (text.starts_with("Ignoring ") && text.ends_with(" lines in output.")) {
            continue;
        }
        if let (true, Some(last)) = (indented, warnings.last_mut()) {
            last.push_str(if last.ends_with(':') { " " } else { ": " });
            last.push_str(text);
        } else if !warnings.iter().any(|w| w == text) {
            warnings.push(text.to_string());
        }
    }
    if warnings.len() > MAX_WARNINGS {
        let more = warnings.len() - MAX_WARNINGS;
        warnings.truncate(MAX_WARNINGS);
        warnings.push(format!("…and {more} more warnings."));
    }
    warnings
}

/// pdb2pqr's reason for failing: its CRITICAL and ERROR lines, or else the last line of a Python
/// traceback that names an error.
fn pdb2pqr_failure(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let mut reasons: Vec<&str> = Vec::new();
    for line in stderr.lines() {
        let reason = line.strip_prefix("CRITICAL:").or_else(|| line.strip_prefix("ERROR:")).map(str::trim);
        if let Some(reason) = reason.filter(|r| !r.is_empty() && *r != "Giving up." && !reasons.contains(r)) {
            reasons.push(reason);
        }
    }
    if reasons.is_empty() {
        let error = stderr.lines().rev().find(|l| {
            let name = l.split(':').next().unwrap_or_default();
            !l.starts_with(char::is_whitespace) && l.contains(": ") && (name.ends_with("Error") || name.ends_with("Exception"))
        });
        match error {
            Some(error) => format!("pdb2pqr failed: {}", error.trim()),
            None => format!("pdb2pqr failed ({}).", output.status),
        }
    } else {
        format!("pdb2pqr failed: {}", reasons.join(" "))
    }
}

/// APBS's reason for failing: the lines mentioning an error, or else the last lines it printed.
fn apbs_failure(output: &Output) -> String {
    let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mut reasons: Vec<&str> = lines.iter().copied().filter(|l| l.to_ascii_lowercase().contains("error")).collect();
    reasons.dedup();
    if reasons.is_empty() {
        reasons = lines[lines.len().saturating_sub(3)..].to_vec();
    }
    if reasons.is_empty() {
        format!("APBS failed ({}).", output.status)
    } else {
        format!("APBS failed: {}", reasons.join(" "))
    }
}

/// The one .dx file APBS wrote in `dir`. The input file pdb2pqr writes names it after the PQR
/// file (structure.pqr.dx), but looking for it doesn't depend on that.
fn potential_map(dir: &Path) -> Result<PathBuf, String> {
    let maps: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| format!("Could not read APBS's results: {e}"))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("dx")))
        .collect();
    match <[PathBuf; 1]>::try_from(maps) {
        Ok([map]) => Ok(map),
        Err(maps) if maps.is_empty() => Err("APBS finished without writing a potential map.".into()),
        Err(_) => Err("APBS wrote more than one potential map; Molbourne can show only one.".into()),
    }
}

fn read(path: &Path, what: &str) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("Could not read {what}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_are_fixed_apart_from_force_field_and_ph() {
        let dir = Path::new("/tmp/run");
        let args = pdb2pqr_args(dir, "amber", 6.5, true).unwrap();
        assert_eq!(
            args,
            vec![
                "--log-level=WARNING",
                "--ff=AMBER",
                "--titration-state-method=propka",
                "--with-ph=6.5",
                "--keep-chain",
                "--drop-water",
                &format!("--apbs-input={}", dir.join("structure.in").display()),
                &dir.join("structure.pdb").display().to_string(),
                &dir.join("structure.pqr").display().to_string(),
            ]
        );
        assert!(!pdb2pqr_args(dir, "PARSE", 7.0, false).unwrap().iter().any(|a| a.starts_with("--apbs-input")));
    }

    #[test]
    fn unknown_force_fields_and_impossible_ph_are_refused() {
        let dir = Path::new("/tmp/run");
        assert!(pdb2pqr_args(dir, "--userff=/etc/passwd", 7.0, false).unwrap_err().contains("Unknown force field"));
        assert!(pdb2pqr_args(dir, "PARSE", 15.0, false).unwrap_err().contains("between 0 and 14"));
        assert!(pdb2pqr_args(dir, "PARSE", f64::NAN, false).is_err());
    }

    #[test]
    fn warnings_join_continuation_lines_and_skip_header_notes() {
        let stderr = "WARNING:Unable to find amino or nucleic acid definition for REA.  Parsing as new residue.\n\
            WARNING:PDB2PQR could not identify the following residues and residue numbers as returned by PROPKA or PDB2PKA\n\
            WARNING:             REA 200 A\n\
            WARNING:Ignoring 1571 header lines in output.\n\
            WARNING:Ignoring 22 missing lines in output.\n\
            WARNING:Unable to find amino or nucleic acid definition for REA.  Parsing as new residue.\n\
            INFO:Something else\n";
        assert_eq!(
            warnings(stderr),
            vec![
                "Unable to find amino or nucleic acid definition for REA.  Parsing as new residue.",
                "PDB2PQR could not identify the following residues and residue numbers as returned by PROPKA or PDB2PKA: REA 200 A",
            ]
        );
    }

    #[test]
    fn long_warning_lists_are_cut_short() {
        let stderr: String = (0..30).map(|i| format!("WARNING:Missing atom {i}\n")).collect();
        let list = warnings(&stderr);
        assert_eq!(list.len(), MAX_WARNINGS + 1);
        assert_eq!(list.last().map(String::as_str), Some("…and 10 more warnings."));
    }

    #[cfg(unix)]
    fn output(code: i32, stdout: &str, stderr: &str) -> Output {
        use std::os::unix::process::ExitStatusExt;
        Output { status: std::process::ExitStatus::from_raw(code << 8), stdout: stdout.into(), stderr: stderr.into() }
    }

    #[cfg(unix)]
    #[test]
    fn pdb2pqr_failures_give_its_critical_lines_or_the_python_error() {
        let critical = "WARNING:Unable to find amino or nucleic acid definition for XYZ.\n\
            CRITICAL:No biomolecule heavy atoms found and no ligand present. Unable to proceed.\n\
            CRITICAL:Giving up.\n\
            Traceback (most recent call last):\n  File \"main.py\", line 851, in main_driver\n\
            ValueError: No biomolecule heavy atoms found and no ligand present. Unable to proceed.\n\n\
            The above exception was the direct cause of the following exception:\n\nRuntimeError\n";
        assert_eq!(
            pdb2pqr_failure(&output(1, "", critical)),
            "pdb2pqr failed: No biomolecule heavy atoms found and no ligand present. Unable to proceed."
        );
        let traceback = "Traceback (most recent call last):\n  File \"io.py\", line 482\n    raise IOError(errstr)\n\
            OSError: Could not read structure.pdb\n";
        assert_eq!(pdb2pqr_failure(&output(1, "", traceback)), "pdb2pqr failed: OSError: Could not read structure.pdb");
        assert!(pdb2pqr_failure(&output(2, "", "")).starts_with("pdb2pqr failed ("));
    }

    #[cfg(unix)]
    #[test]
    fn apbs_failures_give_the_lines_mentioning_errors() {
        let stdout = "Parsing input file structure.in...\nrank 0 size 1...\nNOsh:  Error while parsing input file.\n";
        assert_eq!(apbs_failure(&output(13, stdout, "")), "APBS failed: NOsh:  Error while parsing input file.");
        assert_eq!(apbs_failure(&output(13, "one\ntwo\nthree\nfour\n", "")), "APBS failed: two three four");
    }

    #[test]
    fn the_potential_map_is_the_one_dx_file() {
        let dir = TempDir::new("electrostatics-test").unwrap();
        assert!(potential_map(&dir.0).unwrap_err().contains("without writing"));
        fs::write(dir.0.join("structure.pqr.dx"), "").unwrap();
        fs::write(dir.0.join("io.mc"), "").unwrap();
        assert_eq!(potential_map(&dir.0), Ok(dir.0.join("structure.pqr.dx")));
        fs::write(dir.0.join("other.dx"), "").unwrap();
        assert!(potential_map(&dir.0).unwrap_err().contains("more than one"));
    }

    const TWO_RESIDUES: &str = "\
ATOM      1  N   GLY A   1      -1.195   0.000   0.000  1.00  0.00           N
ATOM      2  CA  GLY A   1       0.000   0.000   0.000  1.00  0.00           C
ATOM      3  C   GLY A   1       1.320   0.700   0.000  1.00  0.00           C
ATOM      4  O   GLY A   1       1.400   1.930   0.000  1.00  0.00           O
ATOM      5  N   LYS A   2       2.390  -0.080   0.000  1.00  0.00           N
ATOM      6  CA  LYS A   2       3.720   0.510   0.000  1.00  0.00           C
ATOM      7  C   LYS A   2       4.830  -0.530   0.000  1.00  0.00           C
ATOM      8  O   LYS A   2       4.570  -1.740   0.000  1.00  0.00           O
ATOM      9  CB  LYS A   2       3.890   1.380   1.240  1.00  0.00           C
ATOM     10  CG  LYS A   2       5.200   2.150   1.300  1.00  0.00           C
ATOM     11  CD  LYS A   2       5.320   3.010   2.550  1.00  0.00           C
ATOM     12  CE  LYS A   2       6.630   3.780   2.610  1.00  0.00           C
ATOM     13  NZ  LYS A   2       6.740   4.620   3.830  1.00  0.00           N
END
";

    /// Runs the installed pdb2pqr and APBS on a small made-up peptide; ignored because they may be
    /// absent. Set MOLBOURNE_PDB2PQR to pdb2pqr's path if it isn't on PATH (e.g. in a virtual environment).
    #[test]
    #[ignore]
    fn pdb2pqr_and_apbs_run_on_a_peptide() {
        let pdb2pqr = std::env::var_os("MOLBOURNE_PDB2PQR")
            .map(PathBuf::from)
            .or_else(|| programs::search(&programs::PDB2PQR, None))
            .expect("pdb2pqr is not installed; set MOLBOURNE_PDB2PQR");
        let apbs = programs::search(&programs::APBS, None).expect("APBS is not installed");
        let dir = TempDir::new("electrostatics-test").unwrap();
        prepare(&pdb2pqr, &dir.0, TWO_RESIDUES, "PARSE", 7.0, true).unwrap();
        let pqr = fs::read_to_string(dir.0.join(PQR)).unwrap();
        // Hydrogens were added, and the charges add up to +1 (the lysine side chain; the
        // charged ends cancel).
        let charges: Vec<f64> = pqr
            .lines()
            .filter(|l| l.starts_with("ATOM"))
            .map(|l| l[54..62].trim().parse().unwrap())
            .collect();
        assert!(charges.len() > 13, "{pqr}");
        assert!((charges.iter().sum::<f64>() - 1.0).abs() < 0.01, "{pqr}");
        let status = Command::new(&apbs).arg(APBS_INPUT).current_dir(&dir.0).output().unwrap().status;
        assert!(status.success());
        assert!(read(&potential_map(&dir.0).unwrap(), "map").unwrap().contains("POTENTIAL (kT/e)"));
    }
}
