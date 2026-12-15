import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { ColorNames } from 'molstar/lib/mol-util/color/names';
import { Assistant } from './assistant';
import { ALPHAFOLD_ID, isValidSelection, PDB_ID, SceneActions } from './scene';
import { showToast } from './toast';

const ASSISTANT_TOAST_KEY = 'assistant';
const LOAD_TOAST_KEY = 'load';
const COLOR_TOAST_KEY = 'color';
const ZOOM_TOAST_KEY = 'zoom';

/** Reply toasts stay up at least this long, and longer for long replies, up to the maximum. */
const MIN_REPLY_MS = 8_000;
const MAX_REPLY_MS = 60_000;
/** About 15 characters a second, a comfortable reading pace. */
const READING_MS_PER_CHAR = 65;

function replyTimeout(reply: string) {
  return Math.min(MAX_REPLY_MS, Math.max(MIN_REPLY_MS, reply.length * READING_MS_PER_CHAR));
}

function isColorName(name: string) {
  return Object.prototype.hasOwnProperty.call(ColorNames, name.toLowerCase());
}

export class MolecularCLI {
  private scene: SceneActions;
  private assistant: Assistant;
  private assistantBusy = false;

  constructor(private plugin: PluginUIContext) {
    this.scene = new SceneActions(plugin);
    this.assistant = new Assistant(this.scene);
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
          this.toast('zoom', e instanceof Error ? e.message : String(e), 8_000, ZOOM_TOAST_KEY);
        }
        return;
      }

      case 'reset': {
        if (args.length > 0) break;
        this.plugin.canvas3d?.requestCameraReset();
        return;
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
          this.toast('color', e instanceof Error ? e.message : String(e), 8_000, COLOR_TOAST_KEY);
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
        this.toast(name, `Working on: ${prompt}`, 120_000);
      });
      this.plugin.log.message(`${name}: ${reply}`);
      this.toast(name, reply, replyTimeout(reply));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.plugin.log.error(`${name}: ${message}`);
      this.toast(`${name} error`, message, 15_000);
    } finally {
      this.assistantBusy = false;
    }
  }

  /** Runs a typed load command, showing a failure (e.g. an unknown ID) instead of dropping it. */
  private async load(action: () => Promise<unknown>) {
    try {
      await action();
    } catch (e) {
      this.toast('load', e instanceof Error ? e.message : String(e), 15_000, LOAD_TOAST_KEY);
    }
  }

  private toast(title: string, message: string, timeoutMs = 8_000, key = ASSISTANT_TOAST_KEY) {
    showToast(this.plugin, key, title, message, timeoutMs);
  }
}

