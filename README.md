# Molbourne

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25277056.svg)](https://doi.org/10.5281/zenodo.25277056)

Molbourne is a desktop version of the [Mol*](https://molstar.org) molecular viewer, built with [Tauri 2](https://tauri.app).

![Molbourne showing superoxide dismutase (PDB 2C9V) as a molecular surface colored by element, with the Mol* state tree on the left, structure tools on the right, the assistant's reply in the log, and the PyMOL command bar along the bottom](docs/screenshot.png)

*Superoxide dismutase (PDB 2C9V) as a molecular surface. The log above the command bar shows the assistant's reply after it was asked to brighten the element colors.*

The full Mol* web viewer runs inside a native macOS window. On top of it, the app adds what the browser version lacks:

- A native menu bar with keyboard shortcuts
- Opening and saving files on your own disk, with an Open Recent list
- Saving and reopening Mol* sessions
- PNG export and printing
- Multiple viewer windows
- AlphaFold predictions by UniProt accession, colored by confidence
- A PyMOL-style command bar, with an AI assistant (Gemini, Claude or OpenAI) that takes requests in plain English
- Binding-pocket detection with [fpocket](https://github.com/Discngine/fpocket), through the assistant

The app is developed on macOS. GitHub Actions also builds Windows and Linux installers (see [Automatic builds](#automatic-builds)); on those systems the menus and messages follow local conventions, but they haven't been tried yet.

## Requirements

- macOS with the Xcode Command Line Tools (`xcode-select --install`)
- [Node.js](https://nodejs.org) 20.19+ or 22.12+ (required by Vite)
- [Rust](https://rustup.rs) 1.85 or later (the backend uses the 2024 edition)
- An internet connection, to load structures from the PDB and AlphaFold DB and to use the AI assistant
- Optional: [fpocket](https://github.com/Discngine/fpocket), to find binding pockets (`brew install brewsci/bio/fpocket`)

## Getting started

```sh
npm install
npm run tauri dev
```

This starts the Vite dev server on port 1420 and opens the app. The frontend reloads on save, and the Rust backend rebuilds when you change it. The first run compiles all the Rust dependencies and takes a few minutes.

To work on the viewer alone, `npm run dev` serves it at http://localhost:1420 in an ordinary browser. The menu bar, file dialogs and the assistant need the desktop app and are not available there. The typed commands still work.

## Building the app

```sh
npm run tauri build
```

The app and a disk image are written to:

- `src-tauri/target/release/bundle/macos/Molbourne.app`
- `src-tauri/target/release/bundle/dmg/Molbourne_<version>_<arch>.dmg`

Before building, `tauri build` regenerates `THIRD-PARTY-NOTICES.txt`, and the app ships it, together with `LICENSE`, in `Contents/Resources`. To regenerate the notices by hand, run `npm run notices`.

The build is not signed with a Developer ID or notarized. On another Mac, macOS blocks it the first time it opens; allow it under **System Settings → Privacy & Security**. The builds from GitHub Actions are signed ad hoc, which seals the whole app bundle; without that, macOS can report a downloaded copy as damaged instead of offering to open it. To sign a local build the same way, run `APPLE_SIGNING_IDENTITY=- npm run tauri build`. The Windows installers are unsigned too, so Windows SmartScreen warns on first run (**More info → Run anyway**).

### Automatic builds

Every push to `main`, and every pull request, runs the [Build workflow](.github/workflows/build.yml) on GitHub Actions. It runs the Rust tests and builds installers for macOS, Windows and Linux.

Publishing a release on GitHub runs the workflow on the release's tag and attaches the installers to the release, each twice: once with the version in its name, such as `Molbourne_0.0.2_aarch64.dmg`, and once without, for the download links below. The tag must be `v` followed by the version in `src-tauri/tauri.conf.json`, such as `v0.0.3`; otherwise the build stops before compiling.

The installers for the newest release are under **Assets** on the [latest release page](https://github.com/ragunyrasta/molbourne/releases/latest). Each platform below links to that page, followed by direct downloads of its newest files:

- [macOS](https://github.com/ragunyrasta/molbourne/releases/latest) (Apple silicon): [`Molbourne_aarch64.dmg`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne_aarch64.dmg)
- [Windows](https://github.com/ragunyrasta/molbourne/releases/latest): [`Molbourne_x64_en-US.msi`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne_x64_en-US.msi) or the setup [`Molbourne_x64-setup.exe`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne_x64-setup.exe)
- [Linux](https://github.com/ragunyrasta/molbourne/releases/latest): [`Molbourne_amd64.deb`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne_amd64.deb), [`Molbourne.x86_64.rpm`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne.x86_64.rpm) or the [`Molbourne_amd64.AppImage`](https://github.com/ragunyrasta/molbourne/releases/latest/download/Molbourne_amd64.AppImage)

Pre-releases don't appear there; they are in the [list of all releases](https://github.com/ragunyrasta/molbourne/releases).

Builds of other commits are on the repository's **Actions** tab: open a run and look under **Artifacts**, which are kept for 90 days and need a GitHub account to download. To start a build by hand, use **Run workflow** on the Actions tab.

## Using the app

Each window opens maximized, filling the screen while the menu bar and Dock stay visible. Each window also starts empty. Load a structure with File › Open…, File › Load from PDB…, or `load <PDB ID>` in the command bar.

### Opening and saving

| Menu item | Shortcut | What it does |
|---|---|---|
| File › New Window | ⌘N | Opens another, independent viewer window |
| File › Open… | ⌘O | Adds local files to the scene, or opens a session (replacing the scene) |
| File › Open Recent | | The last 10 files opened or saved |
| File › Load from PDB… | ⌘L | Downloads one or more PDB IDs from RCSB, separated by spaces or commas |
| File › Load from AlphaFold DB… | ⇧⌘L | Downloads AlphaFold predictions by UniProt accession or model ID (see [AlphaFold models](#alphafold-models)) |
| File › Save Session | ⌘S | Saves to this window's current session file, or asks where the first time |
| File › Save Session As… | ⇧⌘S | Saves the session to a new file |
| File › Export Image… | ⇧⌘E | Saves the 3D view as a PNG, using Mol*'s screenshot settings |
| File › Print… | ⌘P | Prints the 3D view |
| Molbourne › Settings… | ⌘, | AI assistant provider, model and API key |
| Help › Mol* Documentation | | Opens the Mol* viewer docs in your browser |

On Windows and Linux, the menus follow those systems' conventions:

- Shortcuts use Ctrl instead of ⌘.
- Settings… (Ctrl+,), Close Window (Ctrl+W) and Quit are at the end of the File menu. Quit is called Exit on Windows.
- About is in the Help menu, and View › Full Screen is F11.
- Linux has no Edit menu, but the usual shortcuts such as Ctrl+C and Ctrl+V still work.

**Open…** accepts any format Mol* reads, including:

- Structures: PDB/PDBQT/PQR, mmCIF/BinaryCIF, SDF/MOL/MOL2, GRO and XYZ
- Volumes: CCP4/MRC, DSN6/BRIX, cube and DX
- Trajectories: DCD, XTC and TRR

Files compressed as `.gz` or `.zip` open too.

Sessions are saved as `.molx` (the default, which includes the loaded data) or `.molj` (the viewer state as JSON).

### Command bar

The `PyMOL>` bar at the bottom of the window accepts these commands:

| Command | Example | Effect |
|---|---|---|
| `load <PDB ID>` or `fetch <PDB ID>` | `load 4hhb` | Downloads the entry from RCSB and adds it to the scene |
| `load <UniProt accession>` or `load <AlphaFold model ID>` | `load P69905` | Downloads the AlphaFold prediction and adds it to the scene |
| `color <color>[, <selection>]` | `color red, chain A` | Colors the selection (or everything) with a CSS color name |
| `zoom [<selection>]` | `zoom resn HEM` | Zooms to the selection; with no selection, shows everything |
| `reset` | `reset` | Resets the camera |

Selections use PyMOL syntax as implemented by Mol*. For example:

- Keywords: `chain A`, `resi 10-20`, `resn HEM`, `name CA`, `elem Fe`, `organic`, `polymer.protein`, `solvent`
- Secondary structure: `ss H` (helix), `ss S` (sheet), `ss L` (loop) and `ss T` (turn), combined as in `ss H+S`
- Operators: `and`, `or`, `not`, `byres`, `around 5`

Helices and sheets are the ones the cartoon shows. Loops are the protein residues in neither. Turns are the loop residues that DSSP assigns as turns, because PDB files don't record turns. `ss T` is an addition to PyMOL's letters.

A few PyMOL forms are not supported: `protein` (use `polymer.protein`), `bychain`, and slash syntax like `/1abc//A`.

Anything that isn't one of the commands above, or isn't well-formed, goes to the AI assistant instead.

### AlphaFold models

Molbourne downloads predicted structures from the [AlphaFold Protein Structure Database](https://alphafold.ebi.ac.uk), always the newest model version. There are three ways:

- File › Load from AlphaFold DB…
- `load <ID>` in the command bar
- Asking the assistant, which can look up the accession in UniProt from a protein or gene name

IDs can be UniProt accessions (`P69905`, or `Q14676-2` for an isoform) or AlphaFold model IDs (`AF-P69905-F1`). A version suffix such as `-v6` is ignored. Some proteins, very long ones especially, have no AlphaFold model.

Each model opens colored by AlphaFold's per-residue confidence (pLDDT), as on the AlphaFold DB website:

- Dark blue: very high confidence (pLDDT above 90)
- Light blue: confident (70–90)
- Yellow: low (50–70)
- Orange: very low (below 50)

To bring these colors back after changing them, ask the assistant to color by confidence.

### Binding pockets

The assistant can find cavities and likely binding pockets with [fpocket](https://github.com/Discngine/fpocket), which you install separately (`brew install brewsci/bio/fpocket` on macOS). The app looks for it on your `PATH` and in Homebrew's folders, so it is found even when you open the app from the Finder.

Ask, for example, `find the pockets and show the most druggable one as a surface`. fpocket runs on your computer on the structure as loaded, or on part of it (`find pockets in chain A`). The assistant gets fpocket's descriptors for the best pockets, including its druggability score (0 to 1; above 0.5 suggests a druggable pocket) and volume, plus the residues lining each one, so it can show, color or zoom to any pocket and answer questions about them.

fpocket ignores water and most ligands, keeping some cofactors such as heme, so the site of a bound ligand is found as a pocket. It can take at most 99,999 atoms; for larger structures, ask for one chain or a few.

### AI assistant

Type a request in plain English, for example:

- `show the ligand as ball-and-stick and color it orange`
- `show only chain A as a cartoon colored by secondary structure`
- `load 1ubq and zoom to residues 40 to 50`
- `load the AlphaFold model of human SOD1`
- `show a molecular surface and make it 50% transparent`
- `make the surface over residues 40 to 50 transparent so the cartoon shows through`
- `make the molecular surface transparent everywhere except around the turns`
- `make the edges between the transparent and solid parts of the surface sharp`
- `find the binding pockets and zoom to the most druggable one`
- `load 1cbs and find its binding pockets`

The assistant can:

- Load PDB entries and AlphaFold predictions, and clear the scene
- Look up a protein's UniProt accession by name and species, so you don't need to know it
- Show or hide atoms in any of these representations: cartoon, ball-and-stick, spacefill, molecular surface, gaussian surface, line, putty and backbone
- Color a selection
- Color by a scheme: chain, element, secondary structure, residue name, hydrophobicity, sequence (rainbow), uncertainty (B-factor or pLDDT), AlphaFold confidence, entity or molecule type
- Make a selection transparent, in every representation or in just one, such as part of a molecular surface
- Turn color smoothing off on the surfaces shown, so transparent or painted patches get sharp edges instead of blending into the rest
- Zoom the camera
- Find binding pockets with fpocket, if it is installed (see [Binding pockets](#binding-pockets))

Its reply appears in a notification and in the Mol* log. The notification stays up longer for longer replies, up to a minute. It remembers earlier requests until you change its settings.

**Setup.** Open **Settings…** (⌘,) and choose a provider, a model and an API key. Settings offers a few suggested models for each provider, and you can type any model ID.

| Provider | Default model | Environment variable |
|---|---|---|
| Google Gemini (default) | `gemini-flash-latest` | `GEMINI_API_KEY` |
| Anthropic Claude | `claude-opus-5-5` | `ANTHROPIC_API_KEY` |
| OpenAI | `gpt-6.1-sol` | `OPENAI_API_KEY` |

A key entered in Settings is saved in your system's credential store:

- On macOS, your login Keychain. macOS may ask once to let the app read it.
- On Windows, Credential Manager.
- On Linux, your keyring (GNOME Keyring or KWallet).

Instead of saving a key, you can set the environment variable listed above. The app only sees it when started from a terminal where it is set, such as with `npm run tauri dev`, and a key saved in Settings takes precedence.

**What is sent.** The app calls the provider directly with your key, so usage is billed to your account. Each request sends three things:

- What you typed
- A short scene summary: entry IDs, chain IDs, ligand codes, atom counts and what is currently shown
- The results of the assistant's actions (for example, how many atoms a selection matched, or the pockets fpocket found and the residues lining them)

Atom coordinates and file contents are never sent. fpocket gets the structure's atoms, but it runs on your computer.

Separately, protein searches go to [UniProt](https://www.uniprot.org), and AlphaFold models are downloaded from AlphaFold DB. Neither receives your API key.

### Where data is stored

The app was first called molstar-desktop. It still stores its data under that name, so settings and keys saved before the rename keep working.

Its settings folder is `com.ragubharadwaj.molstar-desktop`, inside:

- macOS: `~/Library/Application Support/`
- Windows: `%APPDATA%\`
- Linux: `~/.config/`

That folder holds `settings.json` (assistant provider and model choices) and `recent-files.json` (the Open Recent list). API keys are in the credential store under `com.ragubharadwaj.molstar-desktop`, one entry per provider, such as `claude-api-key`.

## How it works

```
src/                      Frontend: TypeScript + Vite, running the Mol* plugin UI
  main.ts                 Creates the viewer and wires up the command bar and menu
  menu.ts                 Handles File-menu actions and Settings (open, save, export, print)
  cli.ts                  Command bar: runs typed commands, sends everything else to the assistant
  scene.ts                Viewer actions (load from PDB or AlphaFold DB, show, hide, color, zoom) addressed by PyMOL selections
  uniprot.ts              UniProt search, used by the assistant to find accessions
  fpocket.ts              Pocket search: writes a structure as PDB for fpocket and maps its pockets to residues
  platform.ts             Platform-specific wording (shortcuts, where keys are stored)
  settings.ts             Settings dialog
  assistant/              AI assistant: tool definitions, the tool-call loop, one adapter per provider
src-tauri/src/            Backend: Rust
  menu.rs                 Native menu bar, New Window, Open Recent, Help
  files.rs                Open/Save dialogs, file reads and writes, the recent-files list
  ai.rs                   Assistant settings and credential-store storage for API keys
  fpocket.rs              Runs fpocket in a temporary folder and reads its results
index.html                Page layout and styles for the command bar, dialogs and printing
```

- **Menus.** The native menu is built in Rust. Menu items that act on the viewer are passed to the focused window, where `src/menu.ts` carries them out.
- **Files.** The web page cannot reach the file system directly. It asks the Rust backend, which only reads or writes files you picked in an Open or Save dialog, plus (for reading) files on the Open Recent list.
- **Commands and the assistant.** Typed commands and the assistant both act on the viewer through the same functions in `src/scene.ts`. The assistant's tools are defined once in `src/assistant/tools.ts` and translated for each provider.

[CLAUDE.md](CLAUDE.md) has more detail, including which files must change together when you add a menu item, an assistant tool or a provider.

## Checks and tests

```sh
npx tsc --noEmit                              # type-check the frontend
cd src-tauri && cargo test                    # Rust unit tests
cd src-tauri && cargo test -- --ignored       # also tests the Keychain (writes and deletes a test item) and runs fpocket
```

For editing, VS Code with the [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) and [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer) extensions is recommended.

## Citing Molbourne

If you use Molbourne in published work, please cite the version you used. The citation details are in [CITATION.cff](CITATION.cff); on GitHub, **Cite this repository** in the sidebar formats them in APA or BibTeX.

Each release, from 0.0.5 on, is archived on Zenodo with a DOI of its own. [10.5281/zenodo.25277056](https://doi.org/10.5281/zenodo.25277056) always leads to the newest release, and its Zenodo page lists every version's DOI; cite the DOI of the version you used.

Molbourne runs the Mol* viewer, so please also cite Mol*:

> Sehnal D, Bittrich S, Deshpande M, Svobodová R, Berka K, Bazgier V, Velankar S, Burley SK, Koča J, Rose AS. Mol* Viewer: modern web app for 3D visualization and analysis of large biomolecular structures. *Nucleic Acids Research* 49(W1), W431–W437 (2021). [doi:10.1093/nar/gkab314](https://doi.org/10.1093/nar/gkab314)

## License

MIT, the same license as Mol*. See [LICENSE](LICENSE).

The built app also contains Mol* and other open-source libraries, each under its own license (mostly MIT and Apache-2.0). Their notices are in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt), which the app ships with. Keep that file with any copy of the app you distribute.

## Acknowledgements

Molbourne is built on the [Mol*](https://molstar.org) viewer; see [Citing Molbourne](#citing-molbourne) for how to cite it.

AlphaFold models come from the AlphaFold Protein Structure Database (Google DeepMind and EMBL-EBI) and are available under CC BY 4.0. If you publish them, cite the database as its website describes.
