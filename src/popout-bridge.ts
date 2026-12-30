import { invoke, isTauri } from '@tauri-apps/api/core';
import { emitTo } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { CliOutput, MolecularCLI } from './cli';

/**
 * The viewer's side of the assistant window (popout.html, src/popout.ts). The command bar and the
 * assistant keep running here, in the window that has the 3D view; the assistant window only sends
 * what is typed in it and shows the transcript this bridge sends back. Events between the two:
 * - popout:ready (to the viewer): the assistant window has loaded; it gets popout:transcript.
 * - popout:input (to the viewer): { text } typed in the assistant window, run like typed here.
 * - popout:entry and popout:transcript (to the assistant window): one new entry, or all of them.
 * - assistant-window (to the viewer, from src-tauri/src/menu.rs): { open } when it opens or closes.
 */

/** One line of the transcript: a typed input, or something the command bar showed. */
export type TranscriptEntry = { time: number } & ({ kind: 'input'; text: string } | CliOutput);

export const POPOUT_LABEL_PREFIX = 'assistant-';
const MAX_ENTRIES = 500;

export class PopoutBridge {
  private entries: TranscriptEntry[] = [];
  private open = false;
  private readonly popoutLabel: string;

  constructor(private plugin: PluginUIContext, private cli: MolecularCLI) {
    this.popoutLabel = isTauri() ? POPOUT_LABEL_PREFIX + getCurrentWebviewWindow().label : '';
    cli.onOutput(output => this.record({ ...output, time: Date.now() }));
  }

  /** Runs a line typed here or in the assistant window, adding it to the transcript first. */
  async run(text: string) {
    const input = text.trim();
    if (!input) return;
    this.record({ kind: 'input', text: input, time: Date.now() });
    await this.cli.execute(input);
  }

  /** Opens the assistant window for this viewer, or brings it to the front. */
  openWindow() {
    return invoke('open_assistant_window');
  }

  async listen() {
    if (!isTauri()) return;
    const window = getCurrentWebviewWindow();
    await window.listen('popout:ready', () => this.send('popout:transcript', this.entries));
    await window.listen<{ text?: unknown }>('popout:input', ({ payload }) => {
      if (typeof payload?.text === 'string') this.run(payload.text).catch(console.error);
    });
    await window.listen<{ open?: unknown }>('assistant-window', ({ payload }) => this.setOpen(payload?.open === true));
  }

  private record(entry: TranscriptEntry) {
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    if (this.open) this.send('popout:entry', entry);
  }

  private send(event: string, payload: unknown) {
    emitTo(this.popoutLabel, event, payload).catch(e => console.warn(`Could not reach the assistant window: ${e}`));
  }

  /** Hides the command bar while the assistant window is open, giving the 3D view its space. */
  private setOpen(open: boolean) {
    this.open = open;
    document.body.classList.toggle('assistant-popped-out', open);
    this.plugin.canvas3d?.requestResize();
    if (!open) document.getElementById('cli-input')?.focus();
  }
}
