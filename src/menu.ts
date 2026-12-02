import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { PluginCommands } from 'molstar/lib/mol-plugin/commands';
import { OpenFiles } from 'molstar/lib/mol-plugin-state/actions/file';
import { Asset } from 'molstar/lib/mol-util/assets';
import { ALPHAFOLD_ID, PDB_ID, SceneActions } from './scene';
import { openSettings } from './settings';
import { showToast } from './toast';

/** Payload of the "menu" event sent by src-tauri/src/menu.rs. */
interface MenuEvent {
  id: string;
  path?: string;
}

const TOAST_KEY = 'file';
const SESSION_EXTENSIONS = ['molx', 'molj'];

/**
 * Menu items that act on the viewer: Settings… and the File menu. The native menu bar, New Window,
 * Open Recent bookkeeping and the file dialogs live in src-tauri/src/menu.rs and files.rs.
 */
export class AppMenu {
  private scene: SceneActions;
  /** Where Save Session writes without asking: the session last opened or saved in this window. */
  private sessionPath?: string;

  constructor(private plugin: PluginUIContext) {
    this.scene = new SceneActions(plugin);
  }

  async listen() {
    if (!isTauri()) return; // Plain browser (`npm run dev`): there is no native menu.
    await getCurrentWebviewWindow().listen<MenuEvent>('menu', ({ payload }) => {
      this.handle(payload).catch(e => this.notify('Error', e instanceof Error ? e.message : String(e), 15_000));
    });
  }

  private async handle({ id, path }: MenuEvent) {
    switch (id) {
      case 'settings': return openSettings(this.plugin);
      case 'open': return this.open();
      case 'open-recent': return this.openPath(path!);
      case 'load-pdb': return this.loadFromPdb();
      case 'load-alphafold': return this.loadFromAlphaFold();
      case 'save-session': return this.saveSession(false);
      case 'save-session-as': return this.saveSession(true);
      case 'export-image': return this.exportImage();
      case 'print': return this.print();
    }
  }

  private async open() {
    const extensions = [...this.plugin.dataFormats.extensions, 'gz', 'zip', ...SESSION_EXTENSIONS];
    const paths = await invoke<string[]>('open_dialog', { extensions });
    for (const path of paths) await this.openPath(path);
  }

  /** Opens a session (replacing the scene) or adds a structure/volume file to it. */
  private async openPath(path: string) {
    const file = new File([await invoke<ArrayBuffer>('read_file', { path })], fileName(path));
    if (isSession(path)) {
      await PluginCommands.State.Snapshots.OpenFile(this.plugin, { file });
      this.sessionPath = path;
    } else {
      await this.plugin.runTask(this.plugin.state.data.applyAction(OpenFiles, {
        files: [Asset.File(file)],
        format: { name: 'auto', params: {} },
        visuals: true,
      }));
    }
    await invoke('add_recent', { path });
  }

  private loadFromPdb() {
    return this.loadIds('Load from PDB', 'One or more IDs, e.g. 1cbs 4hhb', PDB_ID, 'Not a PDB ID', id => this.scene.loadPdb(id));
  }

  private loadFromAlphaFold() {
    return this.loadIds(
      'Load from AlphaFold DB',
      'UniProt accessions or model IDs, e.g. P69905 AF-P00441-F1',
      ALPHAFOLD_ID,
      'Not a UniProt accession or AlphaFold DB ID',
      id => this.scene.loadAlphaFold(id),
    );
  }

  /** Asks for one or more IDs, checks them all, then loads each in turn. */
  private async loadIds(title: string, placeholder: string, pattern: RegExp, invalidMessage: string, load: (id: string) => Promise<unknown>) {
    const input = await askForIds(title, placeholder);
    if (!input) return;
    const ids = input.split(/[\s,]+/).filter(Boolean);
    const invalid = ids.filter(id => !pattern.test(id));
    if (invalid.length > 0) {
      this.notify(title, `${invalidMessage}: ${invalid.join(', ')}`);
      return;
    }
    for (const id of ids) await load(id);
  }

  private async saveSession(saveAs: boolean) {
    let path = saveAs ? undefined : this.sessionPath;
    if (!path) {
      path = await invoke<string | null>('save_dialog', {
        defaultName: this.sessionPath ? fileName(this.sessionPath) : 'Untitled.molx',
        filterName: 'Mol* Session',
        extensions: SESSION_EXTENSIONS,
      }) ?? undefined;
      if (!path) return;
    }
    const type = path.toLowerCase().endsWith('.molj') ? 'molj' : 'molx';
    const session = await this.plugin.managers.snapshot.serialize({ type });
    await writeFile(path, new Uint8Array(await session.arrayBuffer()));
    this.sessionPath = path;
    await invoke('add_recent', { path });
    this.notify('Session saved', fileName(path));
  }

  private async exportImage() {
    const path = await invoke<string | null>('save_dialog', { defaultName: 'molstar.png', filterName: 'PNG Image', extensions: ['png'] });
    if (!path) return;
    await writeFile(path, dataUriToBytes(await this.snapshot()));
    this.notify('Image exported', fileName(path));
  }

  /** WebGL canvases print blank, so print a snapshot image instead (see the print styles in index.html). */
  private async print() {
    let image = document.getElementById('print-snapshot') as HTMLImageElement | null;
    if (!image) {
      image = document.createElement('img');
      image.id = 'print-snapshot';
      image.alt = '';
      document.body.append(image);
    }
    image.src = await this.snapshot();
    await image.decode();
    await invoke('print_window');
  }

  /** PNG data URI of the 3D view, using Mol*'s screenshot settings. */
  private async snapshot() {
    const helper = this.plugin.helpers.viewportScreenshot;
    if (!helper) throw new Error('The 3D view is not ready yet.');
    return helper.getImageDataUri();
  }

  private notify(title: string, message: string, timeoutMs?: number) {
    showToast(this.plugin, TOAST_KEY, title, message, timeoutMs);
  }
}

/** Raw bytes go in the request body; the path travels in a header, percent-encoded to stay ASCII. */
async function writeFile(path: string, bytes: Uint8Array) {
  await invoke('write_file', bytes, { headers: { path: encodeURIComponent(path) } });
}

/** A small dialog asking for IDs; `title` and `placeholder` are fixed strings from this file. */
function askForIds(title: string, placeholder: string): Promise<string | null> {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog';
  // "Load" comes first in the DOM so Enter submits it; CSS shows it on the right, Mac-style.
  dialog.innerHTML = `
    <form method="dialog">
      <label for="load-ids">${title}</label>
      <input id="load-ids" placeholder="${placeholder}" autocomplete="off" spellcheck="false" required>
      <div class="app-dialog-buttons">
        <button value="load" class="app-dialog-default">Load</button>
        <button value="cancel" formnovalidate>Cancel</button>
      </div>
    </form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue === 'load' ? dialog.querySelector('input')!.value.trim() : '';
      dialog.remove();
      resolve(value || null);
    });
    dialog.showModal();
  });
}

function fileName(path: string) {
  return path.split(/[\\/]/).pop() || path;
}

function isSession(path: string) {
  const lower = path.toLowerCase();
  return SESSION_EXTENSIONS.some(ext => lower.endsWith(`.${ext}`));
}

function dataUriToBytes(uri: string) {
  const binary = atob(uri.slice(uri.indexOf(',') + 1));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
