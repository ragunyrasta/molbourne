import { PluginUIContext } from 'molstar/lib/mol-plugin-ui/context';
import { PluginCommands } from 'molstar/lib/mol-plugin/commands';

/** Shows a Mol* toast; a new toast replaces any visible one with the same key. */
export function showToast(plugin: PluginUIContext, key: string, title: string, message: string, timeoutMs = 8_000) {
  // Mol* renders toast messages as HTML, so escape model output, file names and error text.
  PluginCommands.Toast.Show(plugin, { key, title, message: escapeHtml(message), timeoutMs });
}

function escapeHtml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
