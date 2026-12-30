import { emitTo } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { CommandHistory } from './history';
import type { TranscriptEntry } from './popout-bridge';

/**
 * The assistant window (popout.html): a command bar and transcript in a window of its own. What is
 * typed here is sent to the viewer window it belongs to, which runs it and sends back what to show
 * (see src/popout-bridge.ts for the events). Its label is "assistant-" plus the viewer's label.
 */

const LABEL_PREFIX = 'assistant-';

const transcript = document.getElementById('transcript')!;
const empty = document.getElementById('empty')!;
const status = document.getElementById('status')!;
const input = document.getElementById('popout-input') as HTMLInputElement;

const window_ = getCurrentWebviewWindow();
const viewer = window_.label.startsWith(LABEL_PREFIX) ? window_.label.slice(LABEL_PREFIX.length) : 'main';
/** Work under way, by output key, shown in the status line until its next output arrives. */
const progress = new Map<string, string>();

function time(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function element(tag: string, className: string, text: string) {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text; // Never HTML: replies, errors and file names are shown as text.
  return el;
}

function add(entry: TranscriptEntry) {
  if (entry.kind === 'progress') {
    progress.set(entry.key, `${entry.title}: ${entry.text.replace(/…$/, '')}`);
    showStatus();
    return;
  }
  if (entry.kind !== 'input' && entry.kind !== 'warning') {
    progress.delete(entry.key);
    showStatus();
  }
  empty.remove();
  // Keep following new entries unless the user has scrolled up to read earlier ones.
  const atBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 24;
  const row = element('div', `entry ${entry.kind}`, '');
  row.append(element('span', 'time', time(entry.time)));
  row.append(element('span', 'title', entry.kind === 'input' ? 'Molbourne>' : `${entry.title}:`));
  row.append(element('span', 'text', entry.text));
  transcript.append(row);
  if (atBottom) transcript.scrollTop = transcript.scrollHeight;
}

function showStatus() {
  const latest = [...progress.values()].pop();
  status.hidden = latest === undefined;
  status.textContent = latest ?? '';
}

async function main() {
  await window_.listen<TranscriptEntry>('popout:entry', ({ payload }) => add(payload));
  await window_.listen<TranscriptEntry[]>('popout:transcript', ({ payload }) => {
    for (const row of transcript.querySelectorAll('.entry')) row.remove();
    progress.clear();
    // Work still under way shows in the status line; finished work was replaced by its result.
    for (const entry of payload) add(entry);
    transcript.scrollTop = transcript.scrollHeight;
  });
  await emitTo(viewer, 'popout:ready');

  const history = new CommandHistory();
  history.attach(input);
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const text = input.value;
    input.value = '';
    history.add(text);
    if (text.trim()) emitTo(viewer, 'popout:input', { text }).catch(console.error);
  });
  input.focus();
}

main().catch(e => {
  console.error(e);
  add({ kind: 'error', title: 'Assistant window', text: `Could not connect to the viewer window: ${e}`, key: 'popout', time: Date.now() });
});
