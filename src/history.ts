import { PLATFORM } from './platform';

/**
 * Bash-style command history for the command bar. Up and Down (and on macOS, Control-P and
 * Control-N) step through earlier commands; the line being typed is kept and comes back after the newest entry.
 * Like bash, a command is not saved when it is empty, starts with a space, or repeats the one
 * before it. History is kept in localStorage, so it lasts between launches and is shared by every
 * window: each window adds to what is stored rather than overwriting it.
 */

const STORAGE_KEY = 'molbourne.commandHistory';
const MAX_ENTRIES = 500;
/** Ctrl+P and Ctrl+N are Print and New Window on Windows and Linux (src-tauri/src/menu.rs). */
const EMACS_KEYS = PLATFORM === 'macos';

function load(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

export class CommandHistory {
  private entries = load();
  /** The entry being shown, or entries.length while editing the new line. */
  private index = this.entries.length;
  /** The line that was being typed before stepping back into the history. */
  private draft = '';

  /** Saves a command that was run, and goes back to an empty new line. */
  add(command: string) {
    if (command.trim() && !command.startsWith(' ')) {
      // Read again so commands run in other windows since this one loaded aren't lost.
      const entries = load();
      if (entries[entries.length - 1] !== command) entries.push(command);
      this.entries = entries.slice(-MAX_ENTRIES);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.entries));
      } catch (e) {
        console.warn('Could not save the command history:', e);
      }
    }
    this.index = this.entries.length;
    this.draft = '';
  }

  /** Returns the earlier entry to show, or undefined at the oldest one. */
  previous(current: string): string | undefined {
    if (this.index === 0) return undefined;
    if (this.index === this.entries.length) this.draft = current;
    return this.entries[--this.index];
  }

  /** Returns the later entry to show (the draft after the newest), or undefined on the new line. */
  next(): string | undefined {
    if (this.index >= this.entries.length) return undefined;
    this.index++;
    return this.index === this.entries.length ? this.draft : this.entries[this.index];
  }

  /** Wires the history to a text input. Call before adding the input's Enter handler. */
  attach(input: HTMLInputElement) {
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.altKey || e.metaKey || e.shiftKey) return;
      const ctrl = e.ctrlKey;
      if (ctrl && !EMACS_KEYS) return;
      let value: string | undefined;
      if ((!ctrl && e.key === 'ArrowUp') || (ctrl && e.key === 'p')) value = this.previous(input.value);
      else if ((!ctrl && e.key === 'ArrowDown') || (ctrl && e.key === 'n')) value = this.next();
      else return;
      // Up would otherwise move the caret to the start of the line.
      e.preventDefault();
      if (value === undefined) return;
      input.value = value;
      input.setSelectionRange(value.length, value.length);
    });
  }
}
