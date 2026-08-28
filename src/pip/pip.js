/**
 * PiP window controller — pure renderer.
 *
 * Runs inside src/pip/pip.html, which the content script mounts as an iframe in
 * the Document Picture-in-Picture window. Speech recognition and audio capture
 * happen in the offscreen document; this page receives MSG.TRANSCRIPT and:
 *   - shows live captions + the ISL gloss breakdown
 *   - feeds finalised text to the SignEngine (Three.js avatar)
 *   - shows a fingerspelling indicator for words with no dedicated sign
 *   - exposes controls (speed, opacity, captions, model, pause, mute, reset)
 */

import { SignEngine } from '../core/signEngine.js';
import { getSettings, setSettings, onSettingsChanged } from '../common/settings.js';
import { MSG } from '../common/messages.js';

const $ = (id) => document.getElementById(id);
const canvas = $('avatar');

let settings = null;
let engine = null;
let paused = false;
let muted = false;
let fingerspellTimer = 0;

function bootEngine() {
  engine = new SignEngine(canvas, {
    model: settings.avatarModel,
    speed: settings.signSpeed,
    modelUrls: {
      default: chrome.runtime.getURL('src/assets/models/ybot.glb'),
      human: chrome.runtime.getURL('src/assets/models/brunette.glb'),
    },
    onState: (state) => {
      $('badge').className = 'badge' + (state === 'signing' ? ' is-signing' : state === 'loading' ? ' is-loading' : '');
      $('badgeText').textContent = state;
    },
    onGloss: (tokens) => { $('captionGloss').textContent = tokens.join('  ·  '); },
    onFingerspell: (word) => {
      $('fingerspellWord').textContent = word.toUpperCase();
      $('fingerspell').classList.add('is-on');
      clearTimeout(fingerspellTimer);
      fingerspellTimer = setTimeout(() => $('fingerspell').classList.remove('is-on'), 2600);
    },
  });
}

function sign(text) {
  if (!text || paused) return;
  engine.enqueue(text, { append: settings.liveMode });
}

function setCaption(text, interim) {
  const node = $('captionText');
  node.textContent = text || (interim ? '…' : 'Waiting for speech…');
  node.className = interim ? 'interim' : 'final';
}

function setStatus(text, isError = false) {
  const node = $('status');
  node.textContent = text || '';
  node.className = 'status' + (isError ? ' is-error' : '');
}

// --- settings -> UI -------------------------------------------------

function applySettings() {
  document.documentElement.style.setProperty('--avatar-opacity', String(settings.opacity));
  $('speed').value = settings.signSpeed;
  $('speedVal').textContent = `${settings.signSpeed}×`;
  $('opacity').value = settings.opacity;
  $('captions').classList.toggle('is-hidden', !settings.captions);
  $('captionsBtn').classList.toggle('is-active', settings.captions);
  $('modelBtn').textContent = settings.avatarModel === 'human' ? '🧍 Human' : '🧍 Default';
  if (engine) {
    engine.setSpeed(settings.signSpeed);
    engine.setModel(settings.avatarModel);
  }
}

function reflectState(s) {
  if (typeof s.paused === 'boolean') paused = s.paused;
  if (typeof s.muted === 'boolean') muted = s.muted;
  $('pauseBtn').textContent = paused ? '▶ Resume' : '⏸ Pause';
  $('pauseBtn').classList.toggle('is-active', paused);
  $('muteBtn').textContent = muted ? '🔇 Unmute' : '🎙 Mute';
  $('muteBtn').classList.toggle('is-active', muted);
  if (paused) { engine?.stop(); setStatus('Paused'); }
  else if (muted) setStatus('Muted');
  else if (s.capture === 'error' && s.captureDetail) setStatus(s.captureDetail, true);
  else if (s.capture === 'running') {
    const detail = s.captureDetail || '';
    setStatus(detail.startsWith('tab audio') ? `Listening — ${detail}` : 'Listening — microphone');
  }
  else setStatus('');
}

// --- controls ----------------------------------------------------

function wireControls() {
  $('pauseBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: MSG.TOGGLE_PAUSE }));
  $('muteBtn').addEventListener('click', () => chrome.runtime.sendMessage({ type: MSG.TOGGLE_MUTE }));
  $('resetBtn').addEventListener('click', () => engine?.reset());
  $('modelBtn').addEventListener('click', () => setSettings({ avatarModel: settings.avatarModel === 'human' ? 'default' : 'human' }));
  $('captionsBtn').addEventListener('click', () => setSettings({ captions: !settings.captions }));

  $('speed').addEventListener('input', (event) => {
    const value = Number(event.target.value);
    $('speedVal').textContent = `${value}×`;
    engine?.setSpeed(value);
  });
  $('speed').addEventListener('change', (event) => setSettings({ signSpeed: Number(event.target.value) }));
  $('opacity').addEventListener('input', (event) => document.documentElement.style.setProperty('--avatar-opacity', event.target.value));
  $('opacity').addEventListener('change', (event) => setSettings({ opacity: Number(event.target.value) }));

  window.addEventListener('keydown', (event) => {
    if (event.target.tagName === 'INPUT') return;
    if (event.code === 'Space') { event.preventDefault(); chrome.runtime.sendMessage({ type: MSG.TOGGLE_PAUSE }); }
    else if (event.key.toLowerCase() === 'm') chrome.runtime.sendMessage({ type: MSG.TOGGLE_MUTE });
  });
}

// --- messaging -------------------------------------------------

chrome.runtime.onMessage.addListener((message) => {
  switch (message?.type) {
    case MSG.TRANSCRIPT:
      setCaption(message.text, !message.isFinal);
      if (message.isFinal) sign(message.text);
      break;
    case MSG.STATE_CHANGED:
      reflectState(message.state || {});
      break;
    case MSG.TOGGLE_PAUSE:
      if (typeof message.paused === 'boolean') reflectState({ paused: message.paused });
      break;
    case MSG.TOGGLE_MUTE:
      if (typeof message.muted === 'boolean') reflectState({ muted: message.muted });
      break;
    case MSG.CAPTURE_ERROR:
      setStatus(message.detail || 'Capture error', true);
      break;
    default:
      break;
  }
  return false;
});

// --- boot ----------------------------------------------------

async function main() {
  settings = await getSettings();
  bootEngine();
  wireControls();
  applySettings();

  onSettingsChanged((next) => { settings = next; applySettings(); });

  chrome.runtime.sendMessage({ type: MSG.PIP_READY }, (snapshot) => {
    if (snapshot?.state) reflectState(snapshot.state);
  });

  window.addEventListener('pagehide', () => engine?.dispose());
}

main();
