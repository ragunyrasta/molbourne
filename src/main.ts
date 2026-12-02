import { createPluginUI } from 'molstar/lib/mol-plugin-ui';
import { renderReact18 } from 'molstar/lib/mol-plugin-ui/react18';
import { DefaultPluginUISpec } from 'molstar/lib/mol-plugin-ui/spec';
import { MolecularCLI } from './cli';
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
const inputEl = document.getElementById('cli-input') as HTMLInputElement;

inputEl?.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    const cmd = inputEl.value;
    inputEl.value = '';
    await cli.execute(cmd);
  }
});

  // Example: Load structure from RCSB (BinaryCIF format)
  const data = await plugin.builders.data.download({
    url: 'https://models.rcsb.org/1cbs.bcif',
    isBinary: true,
  });

  const trajectory = await plugin.builders.structure.parseTrajectory(data, 'mmcif');
  await plugin.builders.structure.hierarchy.applyPreset(trajectory, 'default');
}

window.addEventListener('DOMContentLoaded', () => {
  initMolstar().catch(console.error);
});

