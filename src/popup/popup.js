/** Popup — master on/off plus settings. Writes chrome.storage; the service worker reacts. */

import { getSettings, setSettings, onSettingsChanged } from '../common/settings.js';
import { MSG } from '../common/messages.js';

const $ = (id) => document.getElementById(id);
let settings = null;

function render() {
  $('enabled').checked = settings.enabled;
  $('settingsCard').toggleAttribute('disabled', false);
  $('signSpeed').value = settings.signSpeed;
  $('speedVal').textContent = `${settings.signSpeed}×`;
  $('avatarModel').value = settings.avatarModel;
  $('captions').checked = settings.captions;
  $('autoOpenPip').checked = settings.autoOpenPip;
  $('sttEndpoint').value = settings.sttEndpoint || '';
  for (const btn of $('audioSource').querySelectorAll('button')) {
    btn.classList.toggle('is-active', btn.dataset.value === settings.audioSource);
  }
}

function setStatus(text, isError = false) {
  const node = $('status');
  node.textContent = text;
  node.className = 'status' + (isError ? ' err' : '');
}

function reflectState(state) {
  if (!state) return;
  if (state.capture === 'error') setStatus(state.captureDetail || 'Capture error', true);
  else if (state.capture === 'running') setStatus(state.paused ? 'Paused' : state.muted ? 'Muted' : 'Active — signing this tab');
  else if (settings.enabled) setStatus(state.pipOpen ? 'Active' : 'Armed — open the sign window on the page');
  else setStatus('Off');
}

// --- wiring ---------------------------------------------------------

$('enabled').addEventListener('change', (event) => {
  chrome.runtime.sendMessage({ type: MSG.SET_ENABLED, enabled: event.target.checked });
});

$('audioSource').addEventListener('click', (event) => {
  const btn = event.target.closest('button');
  if (btn) setSettings({ audioSource: btn.dataset.value });
});

$('signSpeed').addEventListener('input', (event) => {
  $('speedVal').textContent = `${event.target.value}×`;
});
$('signSpeed').addEventListener('change', (event) => setSettings({ signSpeed: Number(event.target.value) }));
$('avatarModel').addEventListener('change', (event) => setSettings({ avatarModel: event.target.value }));
$('captions').addEventListener('change', (event) => setSettings({ captions: event.target.checked }));
$('autoOpenPip').addEventListener('change', (event) => setSettings({ autoOpenPip: event.target.checked }));
$('sttEndpoint').addEventListener('change', (event) => setSettings({ sttEndpoint: event.target.value.trim() }));

// The permission prompt closes the popup (focus loss) and aborts getUserMedia
// with "Permission dismissed", so the grant has to happen on its own tab.
$('grantMic').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/permission/permission.html') });
  window.close();
});

function reflectMicGrant(granted) {
  const btn = $('grantMic');
  if (granted) {
    btn.textContent = 'Microphone access granted ✓';
    btn.classList.add('ok');
    $('micStatus').textContent = 'The extension can transcribe the mic without prompting.';
  } else {
    btn.textContent = 'Grant microphone access';
    btn.classList.remove('ok');
    $('micStatus').textContent = '';
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === MSG.STATE_CHANGED) reflectState(message.state);
  return false;
});

// --- boot ----------------------------------------------------------

async function main() {
  settings = await getSettings();
  render();
  onSettingsChanged((next) => { settings = next; render(); });

  try {
    const stored = await chrome.storage.local.get('yapRender.micGranted');
    reflectMicGrant(Boolean(stored['yapRender.micGranted']));
  } catch { /* noop */ }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes['yapRender.micGranted']) {
      reflectMicGrant(Boolean(changes['yapRender.micGranted'].newValue));
    }
  });

  chrome.runtime.sendMessage({ type: MSG.GET_STATE }, (response) => {
    if (response?.state) reflectState(response.state);
  });
}

main();
