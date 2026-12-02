/** Platform-specific wording, matching each platform's menu layout (src-tauri/src/menu.rs). */

export type Platform = 'macos' | 'windows' | 'linux';

declare global {
  interface Window {
    /** Set by the "platform" plugin in src-tauri/src/lib.rs before any page script runs. */
    __MOLBOURNE_OS__?: string;
  }
}

/** The OS from the desktop app, or a guess from the browser under `npm run dev`. */
function detect(): Platform {
  const os = window.__MOLBOURNE_OS__ ?? (/Mac/.test(navigator.userAgent) ? 'macos' : /Win/.test(navigator.userAgent) ? 'windows' : 'linux');
  return os === 'macos' || os === 'windows' ? os : 'linux';
}

export const PLATFORM: Platform = detect();

/** Where to find Settings, for messages: the app menu on macOS, the File menu elsewhere. */
export const SETTINGS_HINT = PLATFORM === 'macos' ? 'Settings… (⌘,)' : 'File › Settings… (Ctrl+,)';

/** Where Settings saves API keys (src-tauri/src/ai.rs uses each platform's credential store). */
export const KEY_STORE = { macos: 'the macOS Keychain', windows: 'Windows Credential Manager', linux: 'your system keyring' }[PLATFORM];
