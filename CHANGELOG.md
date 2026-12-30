# Changelog

All notable changes to Molbourne are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.0.11] - 2026-12-30

### Added

- The command bar can move into a window of its own: choose View › Assistant Window (⇧⌘A, or Ctrl+Shift+A on Windows and Linux), or click the ⧉ button at the end of the bar. Commands and requests typed there run in the viewer window, and the assistant window shows the conversation so far, with work under way in a status line. Close it to put the command bar back.

## [0.0.10] - 2026-12-22

### Changed

- The command bar's prompt reads `Molbourne>` instead of `PyMOL>`.

## [0.0.9] - 2026-12-19

### Added

- Field lines can be drawn in proportion to the field: `fieldlines proportional`, or ask for field lines whose density shows the field strength. As many lines start from each patch of surface as the field's flux through it, with no minimum spacing, so they crowd where the field is strong, as in textbook field-line drawings. Evenly spaced lines stay the default (`fieldlines` or `fieldlines even`).

### Changed

- The citation metadata (`CITATION.cff`), which Zenodo uses for each release's record, now describes electrostatics and field lines and lists electrostatics as a keyword.

## [0.0.8] - 2026-12-19

### Added

- Electric field lines (lines of force) of a computed electrostatic potential. Ask the assistant, for example "show the electric field lines", or type `fieldlines` in the command bar (`fieldlines off` removes them). The lines start just outside the surface where the field is strongest, end at the surface or the edge of APBS's grid, and are colored by the potential from blue (positive) to red (negative). They are saved with sessions.
- Command history in the command bar, as in bash: Up and Down (and on macOS, Control-P and Control-N) step through earlier commands and requests. The last 500 are kept between launches and shared by all windows.

## [0.0.7] - 2026-12-18

### Added

- The assistant can add hydrogens and charges with [pdb2pqr](https://github.com/Electrostatics/pdb2pqr), setting protonation states with PROPKA at a pH you choose, and show a structure's electrostatic surface computed with [APBS](https://github.com/Electrostatics/apbs). Ask, for example, "show the electrostatic surface" or "assign charges at pH 5". The result is added as a new structure, such as `1CBS-PQR`, colored by partial charge, or with a molecular surface colored by the potential from red (negative) to blue (positive). Both programs run on your computer.
- Settings has an **External programs** section for the paths of fpocket, pdb2pqr and APBS, with a **Choose…** button for each. For pdb2pqr, the path can be its virtual environment's folder. The README has directions for installing the programs on macOS, Windows and Linux.
- An `electrostatics [<structure>] [<selection>]` command in the command bar does the same without the assistant, with PARSE charges at pH 7, for example `electrostatics` or `electrostatics chain A`.
- The assistant can color by partial charge, for PQR files and the structures pdb2pqr produces.

### Changed

- fpocket's path can be set in Settings. Without one, Molbourne still looks on `PATH` and in Homebrew's folders, and now also in `~/.local/bin`.

## [0.0.6] - 2026-12-18

### Changed

- Updated Vite to 8.3.7.

## [0.0.5] - 2026-12-16

### Added

- The assistant can find binding pockets with [fpocket](https://github.com/Discngine/fpocket), if it is installed (`brew install brewsci/bio/fpocket`). Ask, for example, "find the pockets and show the most druggable one as a surface". fpocket runs on your computer, on the whole structure or on part of it, such as one chain. The assistant gets each pocket's score, druggability, volume and other descriptors, plus the residues lining it, so it can show, color or zoom to a pocket and answer questions about it.
- Molbourne can be cited. The repository has a `CITATION.cff` file, from which GitHub's **Cite this repository** button gives a citation in APA or BibTeX. From this release on, each release is archived on [Zenodo](https://zenodo.org) with a DOI of its own.

### Changed

- The notification with the assistant's reply stays up longer for longer replies, about the time it takes to read them, up to a minute. Short replies still show for 8 seconds.

## [0.0.4] - 2026-12-02

### Changed

- The macOS app is now signed ad hoc, including the copy inside the `.dmg`. It still has no Developer ID, so macOS asks once before opening it, but the whole app bundle is now sealed; before, only its executable was signed, which can make macOS report a downloaded copy as damaged.

## [0.0.3] - 2026-12-02

### Changed

- Each release now gets its installers automatically, built from the release's tag. Every installer is also attached under a name without the version, such as `Molbourne_aarch64.dmg`, so the README's download links always fetch the newest release. The app itself is unchanged from 0.0.2.

## [0.0.2] - 2026-12-02

### Added

- The assistant can make structures see-through, from 0 (opaque) to 1 (invisible) as in PyMOL. It can limit this to part of the structure and to one representation, so a request like "make residues 10–20 of the surface 60% transparent" changes only that patch of the molecular surface and leaves the cartoon underneath solid. Setting 0 makes them opaque again.
- Selections can use secondary structure: `ss H` (helix), `ss S` (sheet), `ss L` (loop) and the new `ss T` (turn), in typed commands and in requests to the assistant, such as "make the molecular surface transparent everywhere except around the turns". Turns are found with DSSP, since PDB files don't record them.
- The assistant can turn color smoothing off on the surfaces shown, so the edges of transparent or painted patches are sharp instead of blending over several ångströms, and turn it back on.

### Fixed

- `ss L` selected the helices and sheets instead of the loops, and `ss` selections matched nothing until a cartoon had been shown.

### Security

- Updated `ws` to 8.23.1 and `cookie` to 0.18.3 to close two Dependabot alerts. Neither affected the app: `ws` isn't part of the app bundle, and Tauri doesn't build `cookie`'s encrypted-cookie code.

[Unreleased]: https://github.com/ragunyrasta/molbourne/compare/v0.0.11...HEAD
[0.0.11]: https://github.com/ragunyrasta/molbourne/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/ragunyrasta/molbourne/compare/v0.0.9...v0.0.10
[0.0.9]: https://github.com/ragunyrasta/molbourne/compare/v0.0.8...v0.0.9
[0.0.8]: https://github.com/ragunyrasta/molbourne/compare/v0.0.7...v0.0.8
[0.0.7]: https://github.com/ragunyrasta/molbourne/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/ragunyrasta/molbourne/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/ragunyrasta/molbourne/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/ragunyrasta/molbourne/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/ragunyrasta/molbourne/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/ragunyrasta/molbourne/compare/v0.0.1-alpha...v0.0.2
