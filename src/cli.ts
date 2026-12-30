import { isTauri } from '@tauri-apps/api/core';
import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { ColorNames } from 'molstar/lib/mol-util/color/names';
import { Assistant } from './assistant';
import { computeElectrostatics } from './electrostatics';
import { FIELD_LINE_MODES } from './field-lines';
import { ALPHAFOLD_ID, isValidSelection, PDB_ID, SceneActions } from './scene';
import { showToast } from './toast';

const ASSISTANT_TOAST_KEY = 'assistant';
const LOAD_TOAST_KEY = 'load';
const COLOR_TOAST_KEY = 'color';
const ZOOM_TOAST_KEY = 'zoom';
const ELECTROSTATICS_TOAST_KEY = 'electrostatics';
const FIELD_LINES_TOAST_KEY = 'field-lines';

/** Entry IDs of the structures pdb2pqr adds, such as 1CBS-PQR and 1CBS-PQR-2. */
const PQR_NAME = /-PQR(-\d+)?$/i;

/** Reply toasts stay up at least this long, and longer for long replies, up to the maximum. */
const MIN_REPLY_MS = 8_000;
const MAX_REPLY_MS = 60_000;
/** About 15 characters a second, a comfortable reading pace. */
const READING_MS_PER_CHAR = 65;

function replyTimeout(reply: string) {
  return Math.min(MAX_REPLY_MS, Math.max(MIN_REPLY_MS, reply.length * READING_MS_PER_CHAR));
}

/** What the command bar shows the user, for the assistant window (src/popout.ts) to show too. */
export interface CliOutput {
  /** progress: work under way, replaced by the next output with the same key. */
  kind: 'progress' | 'notice' | 'reply' | 'warning' | 'error';
  title: string;
  text: string;
  /** The toast key: outputs with the same key are about the same task. */
  key: string;
}

function isColorName(name: string) {
  return Object.prototype.hasOwnProperty.call(ColorNames, name.toLowerCase());
}

export class MolecularCLI {
  private scene: SceneActions;
  private assistant: Assistant;
  private assistantBusy = false;
  private electrostaticsBusy = false;
  private outputListeners = new Set<(output: CliOutput) => void>();

  constructor(private plugin: PluginUIContext) {
    this.scene = new SceneActions(plugin);
    this.assistant = new Assistant(this.scene);
  }

  /** Calls listener with everything the command bar shows from now on; returns a function that stops it. */
  onOutput(listener: (output: CliOutput) => void) {
    this.outputListeners.add(listener);
    return () => this.outputListeners.delete(listener);
  }

  async execute(rawInput: string) {
    const input = rawInput.trim();
    if (!input) return;

    const [cmd, ...args] = input.split(/\s+/);
    const rest = args.join(' ');

    // Typed commands run only when well-formed; otherwise (e.g. "color the ligand by element") fall through to the assistant.
    switch (cmd.toLowerCase()) {
      case 'load':
      case 'fetch': {
        // Syntax: load <PDB ID> (from RCSB) or load <UniProt accession or AF-… ID> (from AlphaFold DB).
        if (args.length !== 1) break;
        const [id] = args;
        if (PDB_ID.test(id)) return this.load(() => this.scene.loadPdb(id.toLowerCase()));
        if (ALPHAFOLD_ID.test(id)) return this.load(() => this.scene.loadAlphaFold(id));
        break;
      }

      case 'zoom': {
        // Syntax: zoom [<PyMOL selection>]; no selection (or "all") resets the view.
        // Text that isn't a valid selection, e.g. "zoom in on the ligand", goes to the assistant.
        if (args.length > 0 && !isValidSelection(rest)) break;
        try {
          if (await this.scene.focus(rest) === 0) {
            this.toast('zoom', `'${rest}' matched no atoms.`, 8_000, ZOOM_TOAST_KEY);
          }
        } catch (e) {
          this.toast('zoom', e instanceof Error ? e.message : String(e), 8_000, ZOOM_TOAST_KEY, 'error');
        }
        return;
      }

      case 'reset': {
        if (args.length > 0) break;
        this.plugin.canvas3d?.requestCameraReset();
        return;
      }

      case 'electrostatics': {
        // Syntax: electrostatics [<structure>] [<PyMOL selection>], e.g. "electrostatics chain A".
        // Anything else, e.g. "electrostatics at pH 5", goes to the assistant.
        const names = this.scene.structureNames();
        const named = names.find(name => name.toLowerCase() === args[0]?.toLowerCase());
        const selection = (named ? args.slice(1) : args).join(' ');
        if (selection && !isValidSelection(selection)) break;
        return this.electrostatics(named, selection);
      }

      case 'fieldlines': {
        // Syntax: fieldlines [off | even | proportional] [<structure>]; anything else, e.g. "fieldlines with fewer lines", goes to the assistant.
        const first = args[0]?.toLowerCase();
        const option = first === 'off' || FIELD_LINE_MODES.some(m => m === first) ? first : undefined;
        const words = option ? args.slice(1) : args;
        const named = this.scene.structureNames().find(name => name.toLowerCase() === words[0]?.toLowerCase());
        if (words.length > 1 || (words.length === 1 && !named)) break;
        return this.fieldLines(option === 'off', named, option === 'off' ? undefined : option);
      }

      case 'color': {
        // Syntax: color <color_name>[, <PyMOL selection>]; no selection colors everything.
        const [colorName, selection] = rest.split(',').map(s => s.trim());
        if (!isColorName(colorName)) break;
        try {
          if (await this.scene.color(colorName, selection) === 0) {
            this.toast('color', `'${selection}' matched no atoms.`, 8_000, COLOR_TOAST_KEY);
          }
        } catch (e) {
          this.toast('color', e instanceof Error ? e.message : String(e), 8_000, COLOR_TOAST_KEY, 'error');
        }
        return;
      }
    }

    // Fallback: natural language goes to the AI assistant chosen in Settings.
    await this.askAssistant(input);
  }

  private async askAssistant(prompt: string) {
    // One request at a time: overlapping requests would interleave in the shared chat history.
    if (this.assistantBusy) {
      this.toast('Assistant', 'Still working on the previous request.');
      return;
    }
    this.assistantBusy = true;
    let name = 'Assistant';
    try {
      const reply = await this.assistant.ask(prompt, provider => {
        name = provider.name;
        this.toast(name, `Working on: ${prompt}`, 120_000, ASSISTANT_TOAST_KEY, 'progress');
      });
      this.plugin.log.message(`${name}: ${reply}`);
      this.toast(name, reply, replyTimeout(reply), ASSISTANT_TOAST_KEY, 'reply');
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.plugin.log.error(`${name}: ${message}`);
      this.toast(`${name} error`, message, 15_000);
    } finally {
      this.assistantBusy = false;
    }
  }

  /**
   * Runs pdb2pqr (PARSE charges, pH 7) and APBS, as the assistant's compute_electrostatics does.
   * With no structure named, uses the only one loaded, or else the only one pdb2pqr didn't make.
   */
  private async electrostatics(named: string | undefined, selection: string) {
    const title = 'Electrostatics';
    if (!isTauri()) {
      this.toast(title, 'Electrostatics needs the desktop app, which runs pdb2pqr and APBS.', 8_000, ELECTROSTATICS_TOAST_KEY);
      return;
    }
    if (this.electrostaticsBusy) {
      this.toast(title, 'Still computing the previous electrostatics.', 8_000, ELECTROSTATICS_TOAST_KEY);
      return;
    }
    let structure = named;
    if (!structure) {
      const names = this.scene.structureNames();
      const originals = names.filter(name => !PQR_NAME.test(name));
      if (names.length === 0) {
        this.toast(`${title} error`, 'No structure is loaded.', 8_000, ELECTROSTATICS_TOAST_KEY);
        return;
      }
      if (names.length > 1 && originals.length !== 1) {
        this.toast(`${title} error`, `More than one structure is loaded (${names.join(', ')}); name one, e.g. electrostatics ${originals[0] ?? names[0]}.`,
          15_000, ELECTROSTATICS_TOAST_KEY);
        return;
      }
      structure = names.length > 1 ? originals[0] : names[0];
    }
    this.electrostaticsBusy = true;
    try {
      this.toast(title, `Running pdb2pqr and APBS on ${structure}${selection ? ` (${selection})` : ''}…`, 300_000, ELECTROSTATICS_TOAST_KEY, 'progress');
      const result = await computeElectrostatics(this.scene, { structure, selection });
      const warnings = result.pdb2pqr_warnings ?? [];
      for (const warning of warnings) {
        this.plugin.log.warn(`pdb2pqr: ${warning}`);
        this.emit({ kind: 'warning', title: 'pdb2pqr', text: warning, key: ELECTROSTATICS_TOAST_KEY });
      }
      const message = `Added ${result.structure} (${result.force_field} charges at pH ${result.ph}, net charge ${result.net_charge} e), `
        + `its surface colored by potential: ${result.surface_colors}.`
        + (warnings.length > 0 ? ` pdb2pqr gave ${warnings.length === 1 ? 'a warning' : `${warnings.length} warnings`}; see the log.` : '');
      this.plugin.log.message(`Electrostatics: ${message}`);
      this.toast(title, message, 15_000, ELECTROSTATICS_TOAST_KEY);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.plugin.log.error(`Electrostatics: ${message}`);
      this.toast(`${title} error`, message, 15_000, ELECTROSTATICS_TOAST_KEY);
    } finally {
      this.electrostaticsBusy = false;
    }
  }

  /** Draws (or with off, removes) the field lines of a computed electrostatic potential; mode defaults to even. */
  private async fieldLines(off: boolean, structure: string | undefined, mode: string | undefined) {
    const title = 'Field lines';
    try {
      if (off) {
        const result = await this.scene.removeFieldLines(structure);
        this.toast(title, result.removed ? `Removed the field lines of ${result.structure}.` : `${result.structure} has no field lines shown.`, 8_000, FIELD_LINES_TOAST_KEY);
        return;
      }
      const result = await this.scene.showFieldLines(structure, { mode });
      const how = result.mode === 'proportional' ? ', crowding where the field is strong' : '';
      this.toast(title, `Drew ${result.lines} field lines for ${result.structure}${how}, from blue (positive) toward red (negative).`, 8_000, FIELD_LINES_TOAST_KEY);
    } catch (e) {
      this.toast(`${title} error`, e instanceof Error ? e.message : String(e), 15_000, FIELD_LINES_TOAST_KEY);
    }
  }

  /** Runs a typed load command, showing a failure (e.g. an unknown ID) instead of dropping it. */
  private async load(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (e) {
      this.toast('load', e instanceof Error ? e.message : String(e), 15_000, LOAD_TOAST_KEY, 'error');
    }
  }

  /** Shows a toast, and passes it on as output; titles ending in "error" are errors unless kind says otherwise. */
  private toast(title: string, message: string, timeoutMs = 8_000, key = ASSISTANT_TOAST_KEY, kind?: CliOutput['kind']) {
    showToast(this.plugin, key, title, message, timeoutMs);
    this.emit({ kind: kind ?? (title.endsWith('error') ? 'error' : 'notice'), title, text: message, key });
  }

  private emit(output: CliOutput) {
    for (const listener of this.outputListeners) {
      try {
        listener(output);
      } catch (e) {
        console.error('Command bar output listener failed:', e);
      }
    }
  }
}

