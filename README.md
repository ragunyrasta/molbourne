# Molbourne

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25277056.svg)](https://doi.org/10.5281/zenodo.25277056)

Molbourne is a desktop version of the [Mol*](https://molstar.org) molecular viewer, built with [Tauri 2](https://tauri.app).

![Molbourne showing cellular retinoic acid-binding protein II (PDB 1CBS) as a cartoon inside a see-through molecular surface colored by electrostatic potential, red for negative and blue for positive, with retinoic acid in its binding cavity. The Mol* download panel is on the left, structure tools on the right, the assistant's replies in the log, and the Molbourne command bar along the bottom](docs/screenshot.png)

*Cellular retinoic acid-binding protein II (PDB 1CBS) with retinoic acid in its binding cavity. The see-through surface shows the electrostatic potential computed with pdb2pqr and APBS: red is negative, blue is positive. The log above the command bar shows the assistant's replies.*

The full Mol* web viewer runs inside a native macOS window. On top of it, the app adds what the browser version lacks:

- A native menu bar with keyboard shortcuts
- Opening and saving files on your own disk, with an Open Recent list
- Saving and reopening Mol* sessions
- PNG export and printing
- Multiple viewer windows
- AlphaFold predictions by UniProt accession, colored by confidence
- A PyMOL-style command bar with bash-style history, and an AI assistant (Gemini, Claude or OpenAI) that takes requests in plain English
- Binding-pocket detection with [fpocket](https://github.com/Discngine/fpocket), through the assistant
- Electrostatic potential on the molecular surface: charges and protonation states from [pdb2pqr](https://github.com/Electrostatics/pdb2pqr) (PARSE by default), then the Poisson–Boltzmann solver [APBS](https://github.com/Electrostatics/apbs), with the surface colored red (negative) to blue (positive), and electric field lines around it. Ask the assistant, or type `electrostatics` and `fieldlines` in the command bar

The app is developed on macOS. GitHub Actions also builds Windows and Linux installers (see [Automatic builds](#automatic-builds)); on those systems the menus and messages follow local conventions, but they haven't been tried yet.

## Requirements

- macOS with the Xcode Command Line Tools (`xcode-select --install`)
- [Node.js](https://nodejs.org) 20.19+ or 22.12+ (required by Vite)
- [Rust](https://rustup.rs) 1.85 or later (the backend uses the 2024 edition)
- An internet connection, to load structures from the PDB and AlphaFold DB and to use the AI assistant
- Optional: fpocket, pdb2pqr and APBS, for pockets, charges and electrostatics. Install them yourself and set their paths in Settings (see [External programs](#external-programs)).

## Getting started

```sh
npm install
npm run tauri dev
```

This starts the Vite dev server on port 1420 and opens the app. The frontend reloads on save, and the Rust backend rebuilds when you change it. The first run compiles all the Rust dependencies and takes a few minutes.

To work on the viewer alone, `npm run dev` serves it at http://localhost:1420 in an ordinary browser. The menu bar, file dialogs and the assistant need the desktop app and are not available there. The typed commands still work, except `electrostatics`, which runs programs on your computer.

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
| View › Assistant Window | ⇧⌘A | Moves the command bar into a window of its own (see [Assistant window](#assistant-window)) |
| Molbourne › Settings… | ⌘, | AI assistant provider, model and API key, and the paths of fpocket, pdb2pqr and APBS |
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

The `Molbourne>` bar at the bottom of the window accepts these commands:

| Command | Example | Effect |
|---|---|---|
| `load <PDB ID>` or `fetch <PDB ID>` | `load 4hhb` | Downloads the entry from RCSB and adds it to the scene |
| `load <UniProt accession>` or `load <AlphaFold model ID>` | `load P69905` | Downloads the AlphaFold prediction and adds it to the scene |
| `color <color>[, <selection>]` | `color red, chain A` | Colors the selection (or everything) with a CSS color name |
| `zoom [<selection>]` | `zoom resn HEM` | Zooms to the selection; with no selection, shows everything |
| `reset` | `reset` | Resets the camera |
| `electrostatics [<structure>] [<selection>]` | `electrostatics chain A` | Charges the structure with pdb2pqr (PARSE charges, pH 7), runs APBS, and adds the result with a molecular surface colored by the potential (see [Charges and electrostatics](#charges-and-electrostatics)) |
| `fieldlines [off \| even \| proportional] [<structure>]` | `fieldlines proportional` | Draws the electric field lines of a computed potential, evenly spaced or crowding where the field is strong, or with `off` removes them (see [Field lines](#field-lines)) |

Selections use PyMOL syntax as implemented by Mol*. For example:

- Keywords: `chain A`, `resi 10-20`, `resn HEM`, `name CA`, `elem Fe`, `organic`, `polymer.protein`, `solvent`
- Secondary structure: `ss H` (helix), `ss S` (sheet), `ss L` (loop) and `ss T` (turn), combined as in `ss H+S`
- Operators: `and`, `or`, `not`, `byres`, `around 5`

Helices and sheets are the ones the cartoon shows. Loops are the protein residues in neither. Turns are the loop residues that DSSP assigns as turns, because PDB files don't record turns. `ss T` is an addition to PyMOL's letters.

A few PyMOL forms are not supported: `protein` (use `polymer.protein`), `bychain`, and slash syntax like `/1abc//A`.

Anything that isn't one of the commands above, or isn't well-formed, goes to the AI assistant instead.

The command bar keeps a history, as bash does. Press Up and Down to step through earlier commands and requests (on macOS, Control-P and Control-N work too). Whatever you were typing comes back when you step past the newest one. A line isn't saved if it's empty, if it repeats the one before it, or if it starts with a space. The last 500 lines are kept between launches and shared by all windows.

#### Assistant window

To give the conversation more room, or to keep it beside the 3D view or on another screen, choose View › Assistant Window (⇧⌘A, or Ctrl+Shift+A on Windows and Linux), or click the ⧉ button at the end of the command bar. The command bar moves into a window of its own, and the 3D view takes the space it leaves. Type commands and requests there just as in the bar, with the same history; they run in the viewer window, which updates as you type. The assistant window shows the conversation so far, including what was typed in the bar before it opened: your commands, the assistant's replies, and other messages, with work under way (such as "Working on: …") in a status line above the prompt. Close it to put the command bar back. Each viewer window has its own assistant window, which closes with it, and menu shortcuts such as ⌘S pressed in the assistant window act on its viewer.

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

### External programs

Three of the assistant's abilities use command-line programs that run on your computer. Molbourne doesn't include them, so you install them yourself and then tell Molbourne where they are in Settings.

| Program | Used for | Needs |
|---|---|---|
| [fpocket](https://github.com/Discngine/fpocket) | [Binding pockets](#binding-pockets) | Nothing else. There is no Windows version. |
| [pdb2pqr](https://github.com/Electrostatics/pdb2pqr) | [Charges and electrostatics](#charges-and-electrostatics) | Python 3.10 or later. Install it in a virtual environment. PROPKA, which pdb2pqr uses for protonation states, is installed with it. |
| [APBS](https://github.com/Electrostatics/apbs) | [Charges and electrostatics](#charges-and-electrostatics) | pdb2pqr, which prepares APBS's input. |

Molbourne is developed and tested on macOS. The Windows and Linux directions below follow each program's own instructions, but haven't been tried with Molbourne yet.

#### macOS

```sh
# fpocket and APBS, from the brewsci/bio Homebrew tap
brew install brewsci/bio/fpocket brewsci/bio/apbs

# pdb2pqr, in its own virtual environment
python3 -m venv ~/.venvs/pdb2pqr
~/.venvs/pdb2pqr/bin/pip install pdb2pqr
```

The paths to set in Settings are then:

- fpocket: `/opt/homebrew/bin/fpocket` (`/usr/local/bin/fpocket` on an Intel Mac)
- pdb2pqr: `~/.venvs/pdb2pqr/bin/pdb2pqr`, or just the environment's folder, `~/.venvs/pdb2pqr`
- APBS: `/opt/homebrew/bin/apbs` (`/usr/local/bin/apbs` on an Intel Mac)

Homebrew has prebuilt fpocket and APBS only for Apple silicon, so on an Intel Mac it compiles them, which takes a while.

#### Linux

```sh
# APBS (Debian 12 and later, Ubuntu 24.04 and later; Ubuntu 22.04 has an older APBS, 3.0)
sudo apt install apbs

# pdb2pqr, in its own virtual environment (python3-venv provides venv on Debian and Ubuntu)
sudo apt install python3-venv
python3 -m venv ~/.venvs/pdb2pqr
~/.venvs/pdb2pqr/bin/pip install pdb2pqr

# fpocket has no apt package; build it from source
sudo apt install build-essential git libnetcdf-dev
git clone https://github.com/Discngine/fpocket.git
cd fpocket && make && sudo make install
```

The paths to set in Settings are then:

- fpocket: `/usr/local/bin/fpocket`
- pdb2pqr: `~/.venvs/pdb2pqr/bin/pdb2pqr`, or the environment's folder, `~/.venvs/pdb2pqr`
- APBS: `/usr/bin/apbs`

If you use conda, conda-forge has all three for Linux and macOS (`conda install -c conda-forge fpocket pdb2pqr apbs`). Then set each path to the program in your environment's `bin` folder, which `which fpocket` shows while the environment is active.

#### Windows

fpocket has no Windows version, so pocket detection isn't available on Windows.

1. pdb2pqr: install Python 3.10 or later from [python.org](https://www.python.org/downloads/windows/), then in PowerShell:

   ```powershell
   py -m venv $env:USERPROFILE\venvs\pdb2pqr
   & $env:USERPROFILE\venvs\pdb2pqr\Scripts\pip install pdb2pqr
   ```

2. APBS: from the [APBS releases page](https://github.com/Electrostatics/apbs/releases), download `APBS-<version>.Windows.zip` (for example `APBS-3.5.0.Windows.zip`) and unzip it into a folder you'll keep, such as your user folder. Leave its `bin` folder as it is: `apbs.exe` needs the DLLs next to it.

The paths to set in Settings are then:

- pdb2pqr: `%USERPROFILE%\venvs\pdb2pqr\Scripts\pdb2pqr.exe`, or the environment's folder, `%USERPROFILE%\venvs\pdb2pqr`
- APBS: `...\APBS-3.5.0.Windows\bin\apbs.exe`, in the folder where you unzipped it

#### Setting the paths

Open **Settings…** (⌘, on macOS; File › Settings…, Ctrl+, on Windows and Linux). Under **External programs**, set the path of each program you installed:

- Type or paste the path, or click **Choose…** to pick the program's file.
- For pdb2pqr, you can give the virtual environment's folder instead; Molbourne finds pdb2pqr in its `bin` folder (`Scripts` on Windows). You don't need to activate the environment.
- A path may start with `~` for your home folder.

**Save** checks each path and refuses one that doesn't lead to the program; Molbourne only runs files called `fpocket`, `pdb2pqr` (or `pdb2pqr30`) and `apbs` (with `.exe` on Windows).

Set the paths even if the programs work in your terminal. An app opened from the Finder, the Start menu or a desktop launcher doesn't see the `PATH` your terminal sets up, or an activated virtual environment. When a path is left empty, Molbourne looks for the program on its own `PATH`, in Homebrew's folders and in `~/.local/bin` (where `pipx` and `uv tool` install commands), and Settings shows the copy it found; a pdb2pqr in a virtual environment isn't found that way.

### Binding pockets

The assistant can find cavities and likely binding pockets with [fpocket](https://github.com/Discngine/fpocket), which you install separately (see [External programs](#external-programs)).

Ask, for example, `find the pockets and show the most druggable one as a surface`. fpocket runs on your computer on the structure as loaded, or on part of it (`find pockets in chain A`). The assistant gets fpocket's descriptors for the best pockets, including its druggability score (0 to 1; above 0.5 suggests a druggable pocket) and volume, plus the residues lining each one, so it can show, color or zoom to any pocket and answer questions about them.

fpocket ignores water and most ligands, keeping some cofactors such as heme, so the site of a bound ligand is found as a pocket. It can take at most 99,999 atoms; for larger structures, ask for one chain or a few.

### Charges and electrostatics

The assistant can prepare a structure with [pdb2pqr](https://github.com/Electrostatics/pdb2pqr) and compute its electrostatic potential with [APBS](https://github.com/Electrostatics/apbs), which you install separately (see [External programs](#external-programs)). Ask, for example:

- `show the electrostatic potential on the surface`
- `add hydrogens and charges`
- `assign charges at pH 5 with the AMBER force field`
- `show the electrostatic surface of chain A`
- `make the electrostatic surface colors range from -2 to 2`
- `show the electric field lines`
- `show field lines whose density shows the field strength`

**Charges (pdb2pqr).** pdb2pqr adds hydrogens and missing heavy atoms, sets protonation states with PROPKA at the pH you give (7 by default), and gives each atom a charge and radius from a force field: PARSE by default, or AMBER, CHARMM, PEOEPB, SWANSON or TYL06. The result is added to the scene as a new structure, such as `1CBS-PQR`, colored by partial charge: red negative, white neutral, blue positive, from −1 to +1 e. The original structure stays as it was. The assistant reports the result's net charge and any warnings from pdb2pqr.

pdb2pqr removes water, and leaves out ligands it has no parameters for, which is most of them. Where an atom has alternate locations, only the first is used; in a biological assembly built by symmetry, only the first copy of each chain is used.

**Electrostatics (APBS).** When you ask to see the electrostatic potential on the surface, or type `electrostatics` in the command bar, Molbourne does both steps in one go: it charges the structure with pdb2pqr (PARSE charges at pH 7, unless you ask for others), then runs APBS. APBS solves the Poisson–Boltzmann equation on a grid around the structure that pdb2pqr prepared, using the input file pdb2pqr writes for it: linearized Poisson–Boltzmann, dielectric 2 inside the molecule and 78.54 for water, 298.15 K, no salt. Molbourne adds the prepared structure (`1CBS-PQR`) with a molecular surface colored by the potential, sampled 1.4 Å outside the surface: red at −5 kT/e or below, white at 0, blue at +5 kT/e or above. You can ask for another range. The potential map itself is added to the Mol* state tree, from where you can also show it as isosurfaces.

APBS can take a minute and a lot of memory on large structures: a 137-residue protein needs about 0.8 GB. The input to either program can have at most 99,999 atoms; for larger structures, ask for one chain or a few. A structure too large for one APBS grid is refused with a message asking for a smaller selection.

PQR files you open with **File › Open…** carry charges too. To color them by charge, ask the assistant to color by partial charge.

#### Field lines

Once a potential is computed, ask for the electric field lines (lines of force), or type `fieldlines` in the command bar. Molbourne traces the field, the negative gradient of APBS's potential, from points just outside the surface, strongest field first, keeping lines at least 2 Å apart, and draws up to 300 lines. Each line ends at the surface, at the edge of APBS's grid (about 10 Å out), or where the field fades; lines shorter than 8 Å, mostly short hops between neighboring charged side chains, are left out. The lines run from positive (blue) toward negative (red) regions, and each segment is colored by the potential on the surface's scale, turning gray where it nears zero, so the colors show the direction too. A protein with a net charge sends lines off toward the edge of the grid.

Those evenly spaced lines show the field's shape well, but how crowded they are doesn't show how strong the field is. For that, type `fieldlines proportional`, or ask for field lines whose density shows the field strength. Molbourne then starts as many lines from each patch of surface as the field's flux through it, with no minimum spacing, so lines crowd where the field is strong and thin out where it is weak, as in textbook field-line drawings. A line that leaves the surface and lands on it again is counted once, where it starts, and the number of lines is about 300 rather than exactly. `fieldlines even` (or plain `fieldlines`) goes back to evenly spaced lines.

You can ask for more or fewer lines, or for a wider spacing, for example `show 100 field lines spaced 4 Å apart`. `fieldlines off`, or asking the assistant, removes them. The lines are added under the potential map in the Mol* state tree, where you can change their width, and they are saved with sessions.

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
- `load 1cbs and show the electrostatic potential on its surface`
- `show the electrostatic potential of chain A at pH 5 with the AMBER force field`
- `make the electrostatic surface colors range from -2 to 2`
- `load 1cbs and show the electrostatic field lines around it`

The assistant can:

- Load PDB entries and AlphaFold predictions, and clear the scene
- Look up a protein's UniProt accession by name and species, so you don't need to know it
- Show or hide atoms in any of these representations: cartoon, ball-and-stick, spacefill, molecular surface, gaussian surface, line, putty and backbone
- Color a selection
- Color by a scheme: chain, element, secondary structure, residue name, hydrophobicity, sequence (rainbow), uncertainty (B-factor or pLDDT), AlphaFold confidence, partial charge, entity or molecule type
- Make a selection transparent, in every representation or in just one, such as part of a molecular surface
- Turn color smoothing off on the surfaces shown, so transparent or painted patches get sharp edges instead of blending into the rest
- Zoom the camera
- Find binding pockets with fpocket, if it is installed (see [Binding pockets](#binding-pockets))
- Add hydrogens and charges with pdb2pqr, and compute the electrostatic potential with APBS and show it on the molecular surface, with its electric field lines, if they are installed (see [Charges and electrostatics](#charges-and-electrostatics))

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
- The results of the assistant's actions (for example, how many atoms a selection matched, the pockets fpocket found and the residues lining them, or pdb2pqr's warnings and the net charge)

Atom coordinates and file contents are never sent. fpocket, pdb2pqr and APBS get the structure's atoms, but they run on your computer.

Separately, protein searches go to [UniProt](https://www.uniprot.org), and AlphaFold models are downloaded from AlphaFold DB. Neither receives your API key.

### Where data is stored

The app was first called molstar-desktop. It still stores its data under that name, so settings and keys saved before the rename keep working.

Its settings folder is `com.ragubharadwaj.molstar-desktop`, inside:

- macOS: `~/Library/Application Support/`
- Windows: `%APPDATA%\`
- Linux: `~/.config/`

That folder holds `settings.json` (assistant provider and model choices, and the paths of the external programs) and `recent-files.json` (the Open Recent list). API keys are in the credential store under `com.ragubharadwaj.molstar-desktop`, one entry per provider, such as `claude-api-key`. The command bar's history is kept in the app's web storage, not in the settings folder.

## How it works

```
src/                      Frontend: TypeScript + Vite, running the Mol* plugin UI
  main.ts                 Creates the viewer and wires up the command bar and menu
  menu.ts                 Handles File-menu actions and Settings (open, save, export, print)
  cli.ts                  Command bar: runs typed commands, sends everything else to the assistant
  history.ts              Command bar history (Up and Down, as in bash)
  popout-bridge.ts        The viewer's side of the assistant window: runs what is typed there, sends back the transcript
  popout.ts               The assistant window (popout.html): the command bar and conversation in a window of their own
  scene.ts                Viewer actions (load from PDB or AlphaFold DB, show, hide, color, zoom) addressed by PyMOL selections
  uniprot.ts              UniProt search, used by the assistant to find accessions
  pdb.ts                  Writes loaded atoms as PDB text, the input of fpocket and pdb2pqr
  fpocket.ts              Pocket search: runs fpocket and maps its pockets to residues
  electrostatics.ts       Charges and electrostatics: runs pdb2pqr and APBS and shows their results
  field-lines.ts          Traces and draws the electric field lines of an APBS potential map
  platform.ts             Platform-specific wording (shortcuts, where keys are stored)
  settings.ts             Settings dialog
  assistant/              AI assistant: tool definitions, the tool-call loop, one adapter per provider
src-tauri/src/            Backend: Rust
  menu.rs                 Native menu bar, New Window, Open Recent, Help
  files.rs                Open/Save dialogs, file reads and writes, the recent-files list
  ai.rs                   Assistant settings and credential-store storage for API keys
  programs.rs             Finds fpocket, pdb2pqr and APBS, and checks the paths set in Settings
  fpocket.rs              Runs fpocket in a temporary folder and reads its results
  electrostatics.rs       Runs pdb2pqr, and APBS on its output, in a temporary folder
index.html                Page layout and styles for the command bar, dialogs and printing
popout.html               Page layout and styles for the assistant window
```

- **Menus.** The native menu is built in Rust. Menu items that act on the viewer are passed to the focused window, where `src/menu.ts` carries them out.
- **Files.** The web page cannot reach the file system directly. It asks the Rust backend, which only reads or writes files you picked in an Open or Save dialog, plus (for reading) files on the Open Recent list.
- **Commands and the assistant.** Typed commands and the assistant both act on the viewer through the same functions in `src/scene.ts`. The assistant's tools are defined once in `src/assistant/tools.ts` and translated for each provider.

[CLAUDE.md](CLAUDE.md) has more detail, including which files must change together when you add a menu item, an assistant tool or a provider.

## Checks and tests

```sh
npx tsc --noEmit                              # type-check the frontend
cd src-tauri && cargo test                    # Rust unit tests
cd src-tauri && cargo test -- --ignored       # also tests the Keychain (writes and deletes a test item) and runs fpocket, pdb2pqr and APBS
```

The tests that run fpocket, pdb2pqr and APBS look for them on `PATH` and in the usual folders. For a pdb2pqr in a virtual environment, set `MOLBOURNE_PDB2PQR` to its path, for example `MOLBOURNE_PDB2PQR=~/.venvs/pdb2pqr/bin/pdb2pqr cargo test -- --ignored`.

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
