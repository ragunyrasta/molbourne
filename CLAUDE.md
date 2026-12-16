# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A macOS desktop wrapper around the Mol* (molstar) molecular viewer, built with Tauri v2. The frontend is vanilla TypeScript and Vite (`src/`) and runs the full Mol* plugin UI in a webview. The Rust backend (`src-tauri/`) handles the native menu bar, file I/O, and AI-assistant settings and keys. Below the viewer is a PyMOL-style command bar: well-formed commands run directly, and anything else goes to an LLM assistant (Gemini, Claude, or OpenAI) that drives the viewer through tool calls.

The app is named **Molbourne**; it was first called molstar-desktop. Two things keep the old name on purpose:
- The local folder (`vis/molstar-desktop`).
- The bundle identifier `com.ragubharadwaj.molstar-desktop`. The settings folder and the Keychain service name both derive from it, so changing it would lose users' saved settings and API keys.

This folder is its own git repository (default branch `main`, remote `ragunyrasta/molbourne` on GitHub, public). It sits inside the `Kitari` folder, which is a separate repository that ignores this folder, so run git commands from here.

## Commands

```sh
npm install
npm run tauri dev        # full desktop app; starts Vite on :1420 itself (beforeDevCommand)
npm run dev              # browser only at http://localhost:1420: no native menu, no assistant
npm run tauri build      # release bundle
npm run build            # tsc + vite build
npx tsc --noEmit         # type-check only (strict, noUnusedLocals/Parameters: unused code fails the build)
npm run notices          # regenerate THIRD-PARTY-NOTICES.txt (tauri build also does this via beforeBuildCommand)

cd src-tauri && cargo test                                       # Rust unit tests (src-tauri/src/ai.rs, fpocket.rs)
cd src-tauri && cargo test only_known_providers_are_accepted     # a single test
cd src-tauri && cargo test -- --ignored                          # Keychain round-trip (writes to the real login Keychain) and a real fpocket run
```

There is no linter, no formatter config, and no frontend test suite.

CI (`.github/workflows/build.yml`) runs on pushes to `main`, on pull requests, and by hand. On macOS, Windows and Ubuntu 22.04 it runs `cargo test` and `npm run tauri build`, then uploads the installers as run artifacts. On macOS it builds with `APPLE_SIGNING_IDENTITY=-`, so Tauri signs the app ad hoc before packing it into the `.dmg` (a `codesign` run after the build would miss the `.dmg`'s copy), and a following step fails the build unless both the app and the `.dmg`'s copy pass `codesign --verify --deep --strict`. Publishing a GitHub release also runs it on the release's tag, and a final `attach` job, the only one with write permission, uploads the installers to the release, plus copies without the version in their names (`Molbourne_aarch64.dmg`), which the README's download links reach through `releases/latest/download/`. The tag must be `v` plus the version in `src-tauri/tauri.conf.json` (a `-suffix` is allowed), or the build fails before compiling, because the installers are named after that version. Every run also fails unless `version` in `CITATION.cff` matches `tauri.conf.json`, so a version bump changes `CITATION.cff` (`version` and `date-released`) along with `package.json`, `package-lock.json`, `Cargo.toml` and `Cargo.lock`. Windows and Linux builds compile, but the app has only been tried on macOS.

## Architecture

### Frontend ↔ backend boundaries

- **Menu bar**: `src-tauri/src/menu.rs` builds the native menu in one of two layouts. macOS gets an app menu and a Window menu. Windows and Linux get Settings, Close Window and Quit in File, and About in Help; Linux also has no Edit menu, because its built-in Edit items need libxdo. Close Window, Quit and Full Screen there are custom items handled in Rust, because the built-in ones are macOS-only or unsupported on Linux. The layout is picked with `cfg!` rather than `#[cfg]`, so a macOS build also compiles the Windows/Linux layout. Messages that name a shortcut or the key store come from `src/platform.ts`, which reads the OS that the small `platform` plugin in `lib.rs` injects into each page. The menu code handles New Window, Open Recent bookkeeping, and Help itself. Items that act on the viewer are sent as a `"menu"` event (`{id, path?}`) to the focused window, where `AppMenu` in `src/menu.ts` handles them. `FRONTEND_ITEMS` in `menu.rs` and the `switch` in `menu.ts` must stay in sync, so a new viewer menu item needs changes on both sides.
- **File access is gated in Rust**: the webview has no fs plugin. `capabilities/default.json` grants only `core:default` and `opener:default`. All reads and writes go through commands in `src-tauri/src/files.rs`, and those only allow paths the user picked in `open_dialog` or `save_dialog` this session, or (read-only) paths on the Open Recent list. Any new file flow must get its path from one of those dialogs first. (`fpocket.rs` also writes files, but only in a temporary folder it creates and deletes.) `write_file` takes raw bytes as the request body and the path as a percent-encoded `path` header (see `writeFile` in `src/menu.ts`).
- **Multiple windows**: New Window creates windows labeled `viewer-N` by copying the first window's config in `tauri.conf.json`, so settings there (size, `maximized`) apply to every window. The `windows` list in `capabilities/default.json` (`"main"`, `"viewer-*"`) must match those labels or the new windows lose IPC permissions. Each window has its own `AppMenu`, so the current session path is tracked per window.
- **Settings and API keys** (`src-tauri/src/ai.rs`): the chosen provider and per-provider models live in `settings.json` in the app config directory. Only models that differ from the default are saved, so updated defaults still apply. API keys are stored through the `keyring` crate in the system credential store: the macOS Keychain, Windows Credential Manager, or the Linux Secret Service. The service is the bundle identifier and the account is `{provider}-api-key`. `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, and `OPENAI_API_KEY` are fallbacks. `settings.json` also records which providers have a stored key, so showing key status never touches the store. That field, and the `"keychain"` key source, keep the Keychain name on every platform. A `REVISION` counter increases on every change so open assistant sessions know to restart.

### Command bar → scene

`src/main.ts` creates the Mol* plugin and wires `#cli-input` (in `index.html`) to `MolecularCLI` (`src/cli.ts`). Each window starts with an empty scene. The plugin spec adds Mol*'s `MAQualityAssessment` extension (as the full Mol* viewer does), which registers the `plddt-confidence` color theme; `DefaultPluginUISpec` doesn't include it.

- `MolecularCLI.execute` runs `load`/`fetch`, `zoom`, `reset`, and `color` only when the input is well-formed: a valid PDB ID, a selection Mol* can compile, or a known color name. Anything else, such as "zoom in on the ligand", goes to the assistant. Only one assistant request runs at a time.
- `SceneActions` (`src/scene.ts`) is the single layer that both typed commands and AI tool calls use. Selections are PyMOL syntax compiled by Mol*'s transpiler (`Script(text, 'pymol')`), and selection methods return the number of atoms matched (0 means nothing changed). Mol*'s own `ss` handles only H and S (any other letter matches the helices and sheets), and PDB files don't record turns, so `src/secondary-structure.ts` first rewrites `ss` terms into atom-ID lists for each structure, with turns from DSSP. That's why `SceneActions.select` compiles a selection once per structure. The rewrite never adds parentheses, because Mol*'s parser overflows its stack on `byres ((X) around 5)`. `describe()` produces the plain-text scene summary that starts every assistant request.
- **Loading.** `loadPdb` downloads from RCSB. `loadAlphaFold` asks the AlphaFold DB API (`/api/prediction/<id>`) for the newest model's BinaryCIF URL, so versions are never hard-coded. It then loads the model and applies `plddt-confidence` to the new structure only. `ALPHAFOLD_ID` (UniProt accession, isoform, or `AF-…` model ID) never matches `PDB_ID`, so `load <id>` in the command bar and the File menu dialogs pick the source from the ID's shape. `colorBy('plddt-confidence')` applies only to structures the theme can color (predicted models), and errors if there are none.

### Assistant (`src/assistant/`)

- `providers.ts` is the provider registry: ids, env vars, default and suggested models, and a lazy `load()` so only the chosen SDK is downloaded. Provider ids and env vars must stay in sync with `PROVIDERS` in `src-tauri/src/ai.rs`.
- `claude.ts`, `gemini.ts`, and `openai.ts` each implement `ProviderSession` (`send`, `sendToolResults`) and keep history in that provider's own format: Claude uses the Messages API with a manual, append-only history; Gemini uses the chat API; OpenAI uses the Responses API chained by `previous_response_id`. SDK calls go straight from the webview (`dangerouslyAllowBrowser`) using the user's own key. Each adapter turns SDK errors into user-facing messages in `describeError`.
- `tools.ts` holds `SYSTEM_PROMPT` (which documents the PyMOL subset Mol* supports), `TOOLS` (a JSON Schema subset all three providers accept), and `runTool`. Besides the scene tools, `load_alphafold` and `search_uniprot` exist; `search_uniprot` (`src/uniprot.ts`) queries the UniProt REST API, trying reviewed entries before unreviewed ones, so the model never has to guess an accession. To add a tool, add its definition to `TOOLS`, a case in `runTool`, and usually a `SceneActions` method. Enum values come from `REPRESENTATIONS` and `COLOR_SCHEMES` in `scene.ts`. Failures go back to the model as `{ error }` results so it can retry.
- `find_pockets` runs [fpocket](https://github.com/Discngine/fpocket), which users install themselves (`brew install brewsci/bio/fpocket`). `src/fpocket.ts` writes the structure, or the part a selection matches, as PDB text numbered from 1. `run_fpocket` (`src-tauri/src/fpocket.rs`) runs fpocket on it in a new temporary folder with fixed arguments, and returns each pocket's descriptors from `_info.txt` and the atom serial numbers in its `pocketN_atm.pdb`. fpocket keeps the input's serial numbers, so pockets map back to exact atoms, and PDB fields cut short to fit (chain IDs, residue numbers) don't matter. The five-digit serial number limits input to 99,999 atoms. Polymer atoms are written as ATOM and everything else as HETATM, because fpocket drops water and most HETATM ligands. The search for the binary includes Homebrew's folders, because an app opened from the Finder gets a minimal PATH. When fpocket finds no pockets it exits successfully without writing any output.
- `index.ts` (`Assistant`) runs the loop: up to 8 rounds of tool calls, running each round's calls in order. It reuses the session while `provider|model|revision` is unchanged and drops it after any error, because a history that ends on an unanswered tool call is rejected by the APIs.
- The assistant uses cloud providers only. On-device Apple Intelligence was considered and rejected.

### Licensing

The app's own code is MIT (`LICENSE`). `scripts/third-party-notices.mjs` writes `THIRD-PARTY-NOTICES.txt`. It runs the real Vite build in memory to find which npm packages end up in the bundle, and walks `cargo metadata` for the normal (non-build, non-dev) Rust dependencies. For dual-licensed packages it keeps only the MIT text. Some packages publish no license file. For those, `UPSTREAM_LICENSES` in the script points to texts saved from each package's source repository at its release commit, stored in `scripts/upstream-licenses/`. When the script reports a package with no license text, add an entry there. `bundle.resources` in `tauri.conf.json` copies both files into the `.app`. Because `tauri-build` fails when a resource file is missing, `THIRD-PARTY-NOTICES.txt` must stay in the repo even though it is generated. Regenerate it after adding or upgrading dependencies.

### Citation and Zenodo

`CITATION.cff` drives GitHub's "Cite this repository" box, and Zenodo archives each published GitHub release (pre-releases too, not drafts) and gives it a DOI. Zenodo reads the file from the release's tag but uses only `title`, `authors`, `abstract` (the record's description, used instead of the release notes), `keywords`, `license` and `message` (the record's notes). The record's version and date come from the release tag and publish time. Don't add a `.zenodo.json`: when one exists, Zenodo ignores `CITATION.cff` entirely. `doi` in `CITATION.cff` (and the README badge) is the concept DOI, 10.5281/zenodo.25277056, which resolves to the newest release; leave it, because each version's own DOI is minted only after its tag exists. Validate changes with `cffconvert --validate`; Zenodo uses the same tool, and an invalid file makes the release fail to archive.

### UI conventions

- App styles (command bar, `.app-dialog` modals, print rules) are inline in `index.html`. `src/styles.css` and `src/assets/` are leftovers from the Tauri template and are not imported. The Mol* skin is imported as SCSS in `main.ts`, which is why `sass` is a dependency.
- Dialogs are native `<dialog>` elements built in TypeScript (`askForPdbIds` in `src/menu.ts`, `src/settings.ts`). The default button comes first in the DOM so Enter submits it; CSS `row-reverse` moves it to the right, Mac-style.
- Use `showToast` (`src/toast.ts`) for user messages. Mol* renders toast text as HTML, and `showToast` escapes it, which matters for model output and file names.
- Print: WebGL canvases print blank, so `print()` in `src/menu.ts` puts a snapshot image in `#print-snapshot`, and the `@media print` rules in `index.html` print only that image. Then it calls `print_window`.
- Code that needs Tauri checks `isTauri()` first, so the plain-browser `npm run dev` still loads the viewer.
