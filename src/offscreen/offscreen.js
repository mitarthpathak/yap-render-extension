/**
 * Offscreen document — all audio capture + speech-to-text.
 *
 * It runs at the extension origin, so microphone permission granted once (via
 * the popup) is reused here with no per-site prompt, and it survives while the
 * PiP window is open.
 *
 *   mic source:
 *     Web Speech API (webkitSpeechRecognition) opens the mic and transcribes it
 *     — same engine as the web app. Mute = stop recognition.
 *
 *   tab source:
 *     the tabCapture MediaStream (id from the service worker) is replayed
 *     through an AudioContext so the tab stays audible, and recorded in short
 *     chunks. Web Speech API can't read an arbitrary MediaStream, so each chunk
 *     is transcribed by a local Whisper model (./whisper.js, transformers.js) —
 *     or, if the user set one, POSTed to their own STT endpoint instead.
 *
 * Output: MSG.TRANSCRIPT broadcasts, consumed by the PiP window.
 */

import { MSG } from '../common/messages.js';

const CHUNK_MS = 6000;

let source = null;          // 'mic' | 'tab'
let tabStream = null;
let audioContext = null;
let recorder = null;
let recognition = null;
let recognitionActive = false;
let wantRecognition = false;
let sttEndpoint = '';
let lang = 'en-IN';
let muted = false;
let endpointWarned = false;
let localWhisper = null;    // lazily imported ./whisper.js
let transcribing = false;   // drop overlapping chunks — one decode at a time
let modelAnnounced = false;

function status(state, detail = '') {
  chrome.runtime.sendMessage({ type: MSG.OFFSCREEN_STATUS, state, detail }).catch(() => {});
}
function captureError(detail) {
  chrome.runtime.sendMessage({ type: MSG.CAPTURE_ERROR, detail }).catch(() => {});
}
function emitTranscript(text, isFinal = true) {
  const trimmed = (text || '').trim();
  if (!trimmed) return;
  chrome.runtime.sendMessage({ type: MSG.TRANSCRIPT, text: trimmed, isFinal }).catch(() => {});
}

// --- microphone + Web Speech API -----------------------------------

async function startMic() {
  await stopAll();
  source = 'mic';
  // Web Speech API opens its own mic; a second getUserMedia here only contends
  // for the device and slows the first result. Permission errors surface through
  // recognition.onerror instead. Mute is handled by stopping recognition.
  startRecognition();
}

function buildRecognition() {
  const Ctor = self.SpeechRecognition || self.webkitSpeechRecognition;
  if (!Ctor) {
    status('error', 'Web Speech API is unavailable in this browser build.');
    return null;
  }
  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = lang;
  rec.onstart = () => { recognitionActive = true; status('running', 'microphone'); };
  rec.onerror = (event) => {
    recognitionActive = false;
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      wantRecognition = false;
      status('error', 'Microphone blocked for speech recognition. Grant access from the popup, then toggle off/on.');
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      status('error', `Speech recognition error: ${event.error}`);
    }
  };
  rec.onend = () => {
    recognitionActive = false;
    if (wantRecognition && !muted) setTimeout(startRecognition, 250);
  };
  rec.onresult = (event) => {
    let full = '';
    let finalChunk = '';
    let interim = false;
    for (let i = 0; i < event.results.length; i += 1) full += event.results[i][0]?.transcript || '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      if (event.results[i].isFinal) finalChunk += event.results[i][0]?.transcript || '';
      else interim = true;
    }
    if (full.trim() && interim) emitTranscript(full.trim(), false);
    if (finalChunk.trim()) emitTranscript(finalChunk.trim(), true);
  };
  return rec;
}

function startRecognition() {
  if (source !== 'mic' || muted) return;
  wantRecognition = true;
  if (recognitionActive) return;
  if (!recognition) recognition = buildRecognition();
  if (!recognition) return;
  recognition.lang = lang;
  try { recognition.start(); } catch { /* already starting */ }
}

function stopRecognition() {
  wantRecognition = false;
  if (recognition && recognitionActive) {
    try { recognition.stop(); } catch { /* noop */ }
  }
}

// --- tab audio ----------------------------------------------------

async function startTab(streamId) {
  await stopAll();
  source = 'tab';
  try {
    tabStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false,
    });
  } catch (error) {
    status('error', `tab audio capture failed: ${error.message}`);
    captureError(`Could not read tab audio: ${error.message}`);
    return;
  }
  audioContext = new AudioContext();
  audioContext.createMediaStreamSource(tabStream).connect(audioContext.destination);
  startRecorderLoop();
  status('running', 'tab audio');
}

function pickMimeType() {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find((type) => MediaRecorder.isTypeSupported(type)) || '';
}

function startRecorderLoop() {
  const mimeType = pickMimeType();
  const cycle = () => {
    if (!tabStream) return;
    const chunks = [];
    recorder = new MediaRecorder(tabStream, mimeType ? { mimeType } : undefined);
    recorder.ondataavailable = (event) => { if (event.data?.size) chunks.push(event.data); };
    recorder.onstop = () => {
      // Start the next recording immediately so capture is gap-free, and
      // transcribe this chunk in the background. Drop the chunk if the previous
      // one is still decoding — local Whisper on WASM can run slower than real
      // time and a backlog only grows.
      if (tabStream) cycle();
      if (!muted && chunks.length && !transcribing) {
        transcribing = true;
        Promise.resolve(transcribeChunk(new Blob(chunks, { type: mimeType || 'audio/webm' })))
          .catch(() => {})
          .finally(() => { transcribing = false; });
      }
    };
    recorder.start();
    setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, CHUNK_MS);
  };
  cycle();
}

async function transcribeChunk(blob) {
  if (sttEndpoint) return transcribeViaEndpoint(blob);
  return transcribeViaLocalWhisper(blob);
}

async function transcribeViaLocalWhisper(blob) {
  try {
    if (!localWhisper) localWhisper = await import('./whisper.js');
    if (!modelAnnounced) {
      modelAnnounced = true;
      status('running', 'tab audio — loading speech model (first run downloads ~50 MB)');
    }
    const text = await localWhisper.transcribeBlob(blob, (progress) => {
      if (progress?.status === 'progress' && progress.file && typeof progress.progress === 'number') {
        status('running', `tab audio — downloading model ${Math.round(progress.progress)}%`);
      }
    });
    status('running', 'tab audio');
    emitTranscript(text, true);
  } catch (error) {
    if (!endpointWarned) {
      endpointWarned = true;
      captureError(`On-device speech-to-text failed: ${error.message}. Set an endpoint in the popup, or use mic mode.`);
    }
  }
}

async function transcribeViaEndpoint(blob) {
  try {
    const form = new FormData();
    form.append('file', blob, 'audio.webm');
    form.append('model', 'whisper-large-v3');
    const response = await fetch(sttEndpoint, { method: 'POST', body: form });
    if (!response.ok) {
      if (!endpointWarned) {
        endpointWarned = true;
        captureError(`Speech-to-text endpoint returned ${response.status}. Tab audio still plays; captions stay off until it works.`);
      }
      return;
    }
    const data = await response.json().catch(() => ({}));
    emitTranscript(data.text || data.transcript || '', true);
  } catch (error) {
    if (!endpointWarned) {
      endpointWarned = true;
      captureError(`Speech-to-text request failed: ${error.message}`);
    }
  }
}

// --- lifecycle --------------------------------------------------

async function stopAll() {
  stopRecognition();
  recognition = null;
  recognitionActive = false;
  if (recorder && recorder.state !== 'inactive') { try { recorder.stop(); } catch { /* noop */ } }
  recorder = null;
  tabStream?.getTracks().forEach((track) => track.stop());
  tabStream = null;
  if (audioContext) { await audioContext.close().catch(() => {}); audioContext = null; }
  endpointWarned = false;
  transcribing = false;
  modelAnnounced = false;
  source = null;
}

function applyMuted(next) {
  muted = Boolean(next);
  if (source === 'mic') {
    if (muted) stopRecognition();
    else startRecognition();
  }
}

chrome.runtime.onMessage.addListener((message) => {
  switch (message?.type) {
    case MSG.OFFSCREEN_START:
      sttEndpoint = message.sttEndpoint || '';
      lang = message.lang || 'en-IN';
      muted = Boolean(message.muted);
      if (message.source === 'tab' && message.streamId) startTab(message.streamId);
      else startMic();
      break;
    case MSG.OFFSCREEN_SET_MUTED:
      applyMuted(message.muted);
      break;
    case MSG.OFFSCREEN_STOP:
      stopAll();
      break;
    default:
      break;
  }
  return false;
});
