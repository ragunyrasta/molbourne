import { invoke } from '@tauri-apps/api/core';
import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { activeSelection, AiConfig, PROVIDERS, ProviderId } from './assistant/providers';
import { KEY_STORE } from './platform';
import { showToast } from './toast';

const TOAST_KEY = 'settings';

/** One external program as `get_program_paths` (src-tauri/src/programs.rs) describes it. */
interface ProgramStatus {
  id: string;
  name: string;
  /** The path saved in Settings, if any. */
  saved: string | null;
  /** Whether the saved path still leads to the program. */
  savedExists: boolean;
  /** The copy used when no path is saved: the first on PATH or in the usual folders. */
  found: string | null;
}

/**
 * Settings… (⌘, on macOS, Ctrl+, elsewhere): the assistant's provider, a model per provider, and
 * API keys; and the paths of the external programs (fpocket, pdb2pqr, APBS). src-tauri/src/ai.rs
 * stores keys in the system credential store; the page only ever sends them.
 */
export async function openSettings(plugin: PluginUIContext) {
  // A closed dialog may linger until its close handler runs, so only an open one blocks a second.
  if (document.querySelector('dialog.settings-dialog[open]')) return;
  const [config, programs] = await Promise.all([invoke<AiConfig>('get_ai_config'), invoke<ProgramStatus[]>('get_program_paths')]);
  const providers = Object.values(PROVIDERS);
  const models = Object.fromEntries(providers.map(p => [p.id, config.models[p.id] || p.defaultModel])) as Record<ProviderId, string>;
  /** Pending key changes per provider: a new key, or null to remove the saved one. */
  const keyEdits: Partial<Record<ProviderId, string | null>> = {};
  let current = activeSelection(config).provider.id;

  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog settings-dialog';
  // "Save" comes first in the DOM so Enter submits it; CSS shows it on the right, Mac-style.
  dialog.innerHTML = `
    <form method="dialog">
      <h2>AI Assistant</h2>
      <label for="ai-provider">Provider</label>
      <select id="ai-provider">${providers.map(p => `<option value="${p.id}">${p.label}</option>`).join('')}</select>
      <label for="ai-model">Model</label>
      <input id="ai-model" list="ai-models" autocomplete="off" spellcheck="false" required>
      <datalist id="ai-models"></datalist>
      <label for="ai-key">API key</label>
      <input id="ai-key" type="password" autocomplete="off" spellcheck="false">
      <p class="app-dialog-note" id="ai-key-status"></p>
      <button type="button" class="app-dialog-link" id="ai-key-remove">Remove saved key</button>
      <h2>External programs</h2>
      <p class="app-dialog-note">The assistant runs these to find pockets (fpocket), assign charges (pdb2pqr) and compute electrostatics (APBS).
        Set the path of each program, or of the virtual environment pdb2pqr is in.</p>
      ${programs.map(p => `
        <label for="program-${p.id}">${p.name}</label>
        <div class="app-dialog-path">
          <input id="program-${p.id}" autocomplete="off" spellcheck="false">
          <button type="button" data-choose="${p.id}">Choose…</button>
        </div>
        <p class="app-dialog-note" id="program-${p.id}-status"></p>`).join('')}
      <p class="app-dialog-error" id="program-error" hidden></p>
      <div class="app-dialog-buttons">
        <button value="save" class="app-dialog-default">Save</button>
        <button value="cancel" formnovalidate>Cancel</button>
      </div>
    </form>`;
  const find = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const providerSelect = find<HTMLSelectElement>('ai-provider');
  const modelInput = find<HTMLInputElement>('ai-model');
  const modelList = find<HTMLDataListElement>('ai-models');
  const keyInput = find<HTMLInputElement>('ai-key');
  const keyStatus = find<HTMLParagraphElement>('ai-key-status');
  const removeKey = find<HTMLButtonElement>('ai-key-remove');

  /** Keeps the edits for the provider being shown before switching away or saving. */
  const stash = () => {
    models[current] = modelInput.value.trim() || PROVIDERS[current].defaultModel;
    const typed = keyInput.value.trim();
    if (typed) keyEdits[current] = typed;
  };

  const updateKeyStatus = () => {
    const provider = PROVIDERS[current];
    const source = config.keySources[current];
    const edit = keyEdits[current];
    removeKey.hidden = !(source === 'keychain' && edit !== null);
    keyStatus.textContent = keyInput.value.trim() ? `Will be saved in ${KEY_STORE}.`
      : edit === null ? 'The saved key will be removed when you save.'
      : source === 'keychain' ? `A key is saved in ${KEY_STORE}. Type a new one to replace it.`
      : source === 'environment' ? `Using ${provider.envVar} from the environment. A key saved here takes precedence.`
      : `No ${provider.name} key yet.`;
  };

  const render = () => {
    const provider = PROVIDERS[current];
    providerSelect.value = current;
    modelInput.value = models[current];
    modelInput.placeholder = provider.defaultModel;
    modelList.replaceChildren(...provider.suggestedModels.map(m => Object.assign(document.createElement('option'), { value: m })));
    const edit = keyEdits[current];
    keyInput.value = typeof edit === 'string' ? edit : '';
    keyInput.placeholder = `Paste your ${provider.name} API key`;
    updateKeyStatus();
  };

  const programInput = (p: ProgramStatus) => find<HTMLInputElement>(`program-${p.id}`);
  const updateProgramStatus = (p: ProgramStatus) => {
    const value = programInput(p).value.trim();
    find<HTMLParagraphElement>(`program-${p.id}-status`).textContent = value
      ? (value === p.saved && !p.savedExists ? `${p.name} is no longer at this path.` : '')
      : p.found ? `Not set; using ${p.found}.` : 'Not set, and not found on PATH or in the usual folders.';
  };
  for (const p of programs) {
    const input = programInput(p);
    input.value = p.saved ?? '';
    input.placeholder = `Path to ${p.name}`;
    input.addEventListener('input', () => updateProgramStatus(p));
    updateProgramStatus(p);
  }
  dialog.querySelectorAll<HTMLButtonElement>('button[data-choose]').forEach(button => button.addEventListener('click', async () => {
    const p = programs.find(q => q.id === button.dataset.choose)!;
    try {
      const path = await invoke<string | null>('choose_program', { id: p.id });
      if (path) programInput(p).value = path;
      updateProgramStatus(p);
    } catch (e) {
      find<HTMLParagraphElement>(`program-${p.id}-status`).textContent = e instanceof Error ? e.message : String(e);
    }
  }));

  // Program paths are checked and saved before the dialog closes, so a wrong one can be corrected.
  const programError = find<HTMLParagraphElement>('program-error');
  dialog.querySelector('form')!.addEventListener('submit', async event => {
    if ((event.submitter as HTMLButtonElement | null)?.value !== 'save') return;
    event.preventDefault();
    try {
      await invoke('save_program_paths', { paths: Object.fromEntries(programs.map(p => [p.id, programInput(p).value.trim()])) });
      dialog.close('save');
    } catch (e) {
      programError.textContent = e instanceof Error ? e.message : String(e);
      programError.hidden = false;
      programError.scrollIntoView({ block: 'nearest' });
    }
  });

  providerSelect.addEventListener('change', () => {
    stash();
    current = providerSelect.value as ProviderId;
    render();
  });
  keyInput.addEventListener('input', updateKeyStatus);
  removeKey.addEventListener('click', () => {
    keyEdits[current] = null;
    keyInput.value = '';
    updateKeyStatus();
  });

  dialog.addEventListener('close', async () => {
    const save = dialog.returnValue === 'save';
    if (save) stash();
    dialog.remove();
    if (!save) return;
    try {
      // Only models that differ from the default are saved, so updated defaults still apply.
      const customModels = Object.fromEntries(providers.filter(p => models[p.id] !== p.defaultModel).map(p => [p.id, models[p.id]]));
      await invoke('save_ai_settings', { provider: current, models: customModels });
      for (const [provider, key] of Object.entries(keyEdits)) {
        await invoke('set_api_key', { provider, key });
      }
      showToast(plugin, TOAST_KEY, 'Settings saved', `${PROVIDERS[current].name} · ${models[current]}`);
    } catch (e) {
      showToast(plugin, TOAST_KEY, 'Settings not saved', e instanceof Error ? e.message : String(e), 15_000);
    }
  });

  render();
  document.body.append(dialog);
  dialog.showModal();
}
