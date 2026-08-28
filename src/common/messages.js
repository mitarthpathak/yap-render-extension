/**
 * Message contract shared by every context (service worker, offscreen document,
 * content script, popup, PiP window). Keep this list authoritative — every
 * `chrome.runtime.sendMessage` / port payload uses a `type` from here.
 */

export const MSG = Object.freeze({
  // popup / commands -> service worker
  GET_STATE: 'get-state',
  SET_ENABLED: 'set-enabled',
  SET_SETTINGS: 'set-settings',
  REQUEST_MIC_PERMISSION: 'request-mic-permission',
  TOGGLE_PAUSE: 'toggle-pause',
  TOGGLE_MUTE: 'toggle-mute',

  // content script -> service worker
  PIP_OPENED: 'pip-opened',
  PIP_CLOSED: 'pip-closed',
  CONTENT_READY: 'content-ready',

  // service worker -> content script
  SHOW_LAUNCHER: 'show-launcher',
  HIDE_LAUNCHER: 'hide-launcher',
  OPEN_PIP: 'open-pip',
  CLOSE_PIP: 'close-pip',

  // service worker <-> offscreen document
  OFFSCREEN_START: 'offscreen-start',   // { source: 'mic' | 'tab', streamId?, sttEndpoint, lang }
  OFFSCREEN_STOP: 'offscreen-stop',
  OFFSCREEN_SET_MUTED: 'offscreen-set-muted', // { muted }
  OFFSCREEN_STATUS: 'offscreen-status', // { state, detail? }

  // pipeline output, broadcast by the service worker to PiP + popup
  TRANSCRIPT: 'transcript',             // { text, isFinal }
  CAPTURE_ERROR: 'capture-error',       // { detail }

  // pip window -> service worker
  PIP_READY: 'pip-ready',
  PIP_SET_SETTINGS: 'pip-set-settings',

  // service worker -> pip window
  STATE_CHANGED: 'state-changed',       // full state snapshot
});

/** Fire-and-forget send that never throws on "no receiver". */
export function emit(message) {
  try {
    chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    /* context torn down */
  }
}
