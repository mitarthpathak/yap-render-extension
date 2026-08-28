/**
 * Yap & Render — background service worker (MV3).
 *
 * Owns coordination only:
 *  - which tab is "armed", whether the PiP window is open
 *  - the offscreen document lifecycle (mic / tab-audio capture + STT live there)
 *  - obtaining a tabCapture stream id (must be done from an extension context)
 *  - global hotkeys (commands)
 *  - broadcasting a state snapshot to the popup and PiP window
 *
 * Settings live in chrome.storage.local; popup and PiP write them directly and
 * this worker reacts through chrome.storage.onChanged.
 */

import { MSG } from '../common/messages.js';
import { getSettings, setSettings, DEFAULT_SETTINGS } from '../common/settings.js';

const OFFSCREEN_URL = 'src/offscreen/offscreen.html';

const state = {
  armedTabId: null,
  pipOpen: false,
  paused: false,
  muted: false,
  capture: 'idle', // 'idle' | 'starting' | 'running' | 'error'
  captureDetail: '',
};

// --- helpers ---------------------------------------------------------------

async function currentTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab && tab.id != null && /^https?:/.test(tab.url || '') ? tab.id : null;
}

function tabSend(tabId, message) {
  if (tabId == null) return;
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function broadcast(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

function snapshot() {
  return { type: MSG.STATE_CHANGED, state: { ...state } };
}

function pushState() {
  broadcast(snapshot());
}

function setCapture(status, detail = '') {
  state.capture = status;
  state.captureDetail = detail;
  pushState();
}

async function hasOffscreen() {
  if (chrome.offscreen?.hasDocument) return chrome.offscreen.hasDocument();
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capture microphone or tab audio and run speech-to-text for the sign-language avatar.',
  });
  // createDocument() resolves before offscreen.js has necessarily attached its
  // chrome.runtime.onMessage listener; without this beat the first
  // OFFSCREEN_START can be dropped, leaving a reserved tabCapture stream that
  // then blocks every retry with "Cannot capture a tab with an active stream".
  await new Promise((resolve) => setTimeout(resolve, 200));
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
}

// --- capture lifecycle ----------------------------------------------------

let captureKey = null;

async function startCapture(settings, tabId, { force = false } = {}) {
  // Only (re)start the offscreen capture when something that affects it changed
  // — otherwise a settings tweak (speed, captions…) would cut the audio.
  const key = `${settings.audioSource}|${tabId}|${settings.sttLang}|${settings.sttEndpoint}`;
  if (!force && captureKey === key && (state.capture === 'running' || state.capture === 'starting')) return;

  // Release any capture the offscreen doc still holds before asking Chrome for a
  // new tab stream — getMediaStreamId() throws "Cannot capture a tab with an
  // active stream" while the previous source (mic or a stale tab stream) is live.
  if (captureKey !== null || state.capture !== 'idle') {
    broadcast({ type: MSG.OFFSCREEN_STOP });
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  captureKey = null;

  setCapture('starting');
  await ensureOffscreen();

  let streamId;
  if (settings.audioSource === 'tab') {
    try {
      streamId = await getTabStreamId(tabId);
    } catch (error) {
      captureKey = null;
      setCapture('error', `tab audio capture failed: ${friendlyTabError(error)}`);
      return;
    }
  }

  captureKey = key;
  broadcast({
    type: MSG.OFFSCREEN_START,
    source: settings.audioSource,
    streamId,
    sttEndpoint: settings.sttEndpoint,
    lang: settings.sttLang,
    muted: state.muted,
  });
}

async function getTabStreamId(tabId, canRetry = true) {
  try {
    return await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (error) {
    if (canRetry && /active stream/i.test(error.message || '')) {
      broadcast({ type: MSG.OFFSCREEN_STOP });
      await new Promise((resolve) => setTimeout(resolve, 400));
      return getTabStreamId(tabId, false);
    }
    throw error;
  }
}

function friendlyTabError(error) {
  const message = error?.message || String(error);
  if (/active stream/i.test(message)) {
    return 'this tab is already being captured. Close any screen-share or recording of it, then reopen the sign window.';
  }
  if (/not been invoked|activeTab/i.test(message)) {
    return 'click the Yap & Render toolbar icon on this tab, then toggle on again.';
  }
  return message;
}

function stopCapture() {
  captureKey = null;
  broadcast({ type: MSG.OFFSCREEN_STOP });
  if (state.capture !== 'idle') setCapture('idle');
}

let applying = false;
let applyQueued = false;

async function apply() {
  if (applying) { applyQueued = true; return; }
  applying = true;
  try {
    await applyInner();
  } finally {
    applying = false;
    if (applyQueued) { applyQueued = false; apply(); }
  }
}

async function applyInner() {
  const settings = await getSettings();

  if (settings.enabled && state.armedTabId == null && (await currentTabId()) == null) {
    setCapture('error', 'Open a normal web page (http / https) and toggle Yap & Render on again.');
    return;
  }

  const tabId = state.armedTabId ?? (await currentTabId());

  if (!settings.enabled || tabId == null) {
    if (state.armedTabId != null) {
      tabSend(state.armedTabId, { type: MSG.CLOSE_PIP });
      tabSend(state.armedTabId, { type: MSG.HIDE_LAUNCHER });
    }
    state.armedTabId = null;
    state.pipOpen = false;
    state.capture = 'idle';
    state.captureDetail = '';
    stopCapture();
    await closeOffscreen();
    pushState();
    return;
  }

  state.armedTabId = tabId;
  tabSend(tabId, { type: MSG.SHOW_LAUNCHER });

  if (settings.autoOpenPip && !state.pipOpen) {
    tabSend(tabId, { type: MSG.OPEN_PIP });
  }

  // The offscreen document owns all audio + speech-to-text (mic via Web Speech
  // API, tab audio via tabCapture + a Whisper endpoint). It only needs to run
  // while the PiP window is open and not paused.
  if (state.pipOpen && !state.paused) {
    await startCapture(settings, tabId);
  } else {
    stopCapture();
    await closeOffscreen();
  }
  pushState();
}

// --- events -------------------------------------------------------------

const DEAD_STT_ENDPOINT = 'https://yap-render.vercel.app/api/transcribe';

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await getSettings();
  const migrated = { ...DEFAULT_SETTINGS, ...stored, enabled: false };
  // Older builds shipped a default endpoint that 404s — drop it on upgrade.
  if (migrated.sttEndpoint === DEAD_STT_ENDPOINT) migrated.sttEndpoint = '';
  await setSettings(migrated);
});

chrome.runtime.onStartup.addListener(() => {
  setSettings({ enabled: false });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['yapRender.settings']) apply();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === state.armedTabId) setSettings({ enabled: false });
});

async function togglePause(force) {
  state.paused = typeof force === 'boolean' ? force : !state.paused;
  if (state.paused) stopCapture();
  else await apply();
  broadcast({ type: MSG.TOGGLE_PAUSE, paused: state.paused });
  pushState();
}

function toggleMute(force) {
  state.muted = typeof force === 'boolean' ? force : !state.muted;
  broadcast({ type: MSG.OFFSCREEN_SET_MUTED, muted: state.muted });
  broadcast({ type: MSG.TOGGLE_MUTE, muted: state.muted });
  pushState();
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'toggle-active') {
    const settings = await getSettings();
    await setSettings({ enabled: !settings.enabled });
  } else if (command === 'toggle-pause') {
    await togglePause();
  } else if (command === 'toggle-mute') {
    toggleMute();
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message?.type) {
    case MSG.GET_STATE:
      getSettings().then((settings) => sendResponse({ settings, state: { ...state } }));
      return true;

    case MSG.SET_ENABLED:
      setSettings({ enabled: Boolean(message.enabled) }).then(() => sendResponse({ ok: true }));
      return true;

    case MSG.SET_SETTINGS:
      setSettings(message.patch || {}).then((settings) => sendResponse({ ok: true, settings }));
      return true;

    case MSG.PIP_OPENED:
      state.pipOpen = true;
      state.paused = false;
      apply();
      break;

    case MSG.PIP_CLOSED:
      state.pipOpen = false;
      stopCapture();
      closeOffscreen();
      pushState();
      break;

    case MSG.PIP_READY:
      sendResponse(snapshot());
      return true;

    case MSG.TOGGLE_PAUSE:
      togglePause(typeof message.paused === 'boolean' ? message.paused : undefined);
      break;

    case MSG.TOGGLE_MUTE:
      toggleMute(typeof message.muted === 'boolean' ? message.muted : undefined);
      break;

    case MSG.OFFSCREEN_STATUS:
      if (message.state === 'running') setCapture('running', message.detail || '');
      else if (message.state === 'error') setCapture('error', message.detail || '');
      break;

    case MSG.CAPTURE_ERROR:
      setCapture('error', message.detail || 'capture error');
      break;

    default:
      break;
  }
  return false;
});
