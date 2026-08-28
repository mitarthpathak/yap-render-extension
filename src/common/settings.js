/**
 * Persistent settings, stored in `chrome.storage.local` under a single key so
 * every context reads the same snapshot and can subscribe to changes.
 */

const KEY = 'yapRender.settings';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  audioSource: 'mic',          // 'mic' | 'tab'
  signSpeed: 1,                // 0.5 – 3, matches AvatarPlayer speed prop
  captions: true,
  avatarModel: 'default',      // 'default' (ybot) | 'human' (brunette)
  opacity: 1,                  // PiP canvas opacity, 0.2 – 1
  autoOpenPip: true,           // open the PiP window as soon as a tab is activated
  liveMode: true,              // continuously sign finalized speech chunks
  sttLang: 'en-IN',            // Web Speech API locale (mic mode)
  // Tab-audio transcription has no on-device path (see README) and the web app
  // ships no such route, so there is no working default — leave it blank and let
  // the user paste a Whisper-compatible endpoint (accepts multipart audio,
  // returns { text }). Mic mode needs nothing here.
  sttEndpoint: '',
});

export async function getSettings() {
  const stored = await chrome.storage.local.get(KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[KEY] || {}) };
}

export async function setSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

/** Subscribe to settings changes. Returns an unsubscribe function. */
export function onSettingsChanged(callback) {
  const listener = (changes, area) => {
    if (area === 'local' && changes[KEY]) {
      callback({ ...DEFAULT_SETTINGS, ...(changes[KEY].newValue || {}) });
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
