import { isTauri } from '@tauri-apps/api/core';
import { MAQualityAssessment } from 'molstar/lib/extensions/model-archive/quality-assessment/behavior';
import { PluginSpec } from 'molstar/lib/mol-plugin/spec';
import { createPluginUI } from 'molstar/lib/mol-plugin-ui';
import { renderReact18 } from 'molstar/lib/mol-plugin-ui/react18';
import { DefaultPluginUISpec } from 'molstar/lib/mol-plugin-ui/spec';
import { MolecularCLI } from './cli';
import { CommandHistory } from './history';
import { PLATFORM } from './platform';
import { PopoutBridge } from './popout-bridge';
import { AppMenu } from './menu';


// Mol* default UI styles
import 'molstar/lib/mol-plugin-ui/skin/light.scss';
// import 'molstar/lib/mol-plugin-ui/skin/light.css';

async function initMolstar() {
  const container = document.getElementById('app');
  if (!container) return;
   
  const spec = DefaultPluginUISpec();

  // Initialize the full default Mol* UI
  const plugin = await createPluginUI({
    target: container,
    render: renderReact18,
    spec: {
      ...spec,
      // Adds the 'plddt-confidence' color theme (AlphaFold DB's confidence colors), as the full
      // Mol* viewer does.
      behaviors: [...spec.behaviors, PluginSpec.Behavior(MAQualityAssessment)],
      layout: {
        initial: {
          isExpanded: false,
          showControls: true, // Forces controls panel visibility
          controlsDisplay: 'reactive', // or 'landscape' / 'portrait'
        },
      },
    },
  });
  new AppMenu(plugin).listen().catch(console.error);
  const cli = new MolecularCLI(plugin);
  // The assistant window (View › Assistant Window) sends what is typed there to this window.
  const bridge = new PopoutBridge(plugin, cli);
  bridge.listen().catch(console.error);
  const inputEl = document.getElementById('cli-input') as HTMLInputElement | null;
  if (!inputEl) return;
  const history = new CommandHistory();
  history.attach(inputEl);
  inputEl.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      const cmd = inputEl.value;
      inputEl.value = '';
      history.add(cmd);
      await bridge.run(cmd);
    }
  });
  const popoutButton = document.getElementById('cli-popout') as HTMLButtonElement | null;
  if (popoutButton && isTauri()) {
    popoutButton.title = `Open in a separate window (${PLATFORM === 'macos' ? '⇧⌘A' : 'Ctrl+Shift+A'})`;
    popoutButton.hidden = false;
    popoutButton.addEventListener('click', () => {
      bridge.openWindow().catch(e => console.error('Could not open the assistant window:', e));
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initMolstar().catch(console.error);
});

