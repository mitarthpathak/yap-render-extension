/**
 * On-device speech-to-text for tab audio — Whisper via transformers.js.
 *
 * Web Speech API can't consume a captured MediaStream, so tab audio used to need
 * an external Whisper endpoint. This runs whisper-base locally instead (ONNX
 * Runtime WASM, int8). The model (~50 MB) is fetched from the Hugging Face CDN
 * on first use and cached by transformers.js in the browser's Cache storage —
 * subsequent runs are offline.
 *
 * Only the offscreen document loads this (it owns audio capture). Keep it lazy:
 * nothing downloads until the first tab-audio chunk arrives.
 */

import { pipeline, env } from '../vendor/transformers/transformers.js';

// onnxruntime-web assets: use the copies vendored next to transformers.js rather
// than transformers.js's default jsDelivr URL (blocked — the extension only
// loads 'self').
env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('src/vendor/transformers/');
env.backends.onnx.wasm.numThreads = 1; // no COOP/COEP here, so no SharedArrayBuffer
env.allowLocalModels = false;          // model comes from the HF CDN, then cache

const MODEL_ID = 'onnx-community/whisper-base';
const TARGET_RATE = 16000;

let transcriberPromise = null;

export function loadModel(onProgress) {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      // WASM + q8: the one combo that is both small (~50 MB) and reliably
      // correct. q8 Whisper is garbled on the WebGPU backend, and fp16 for
      // WebGPU is a ~90 MB download — not worth it for chunked captions.
      return pipeline('automatic-speech-recognition', MODEL_ID, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: onProgress,
      });
    })().catch((error) => {
      transcriberPromise = null; // let the next chunk retry
      throw error;
    });
  }
  return transcriberPromise;
}

/**
 * Decode an encoded-audio Blob to the mono 16 kHz Float32 Whisper expects.
 * decodeAudioData resamples to the context's rate, so a 16 kHz context does the
 * resample for free; channels are then averaged to mono.
 */
async function blobToPcm(blob) {
  const buffer = await blob.arrayBuffer();
  const Ctx = self.OfflineAudioContext || self.webkitOfflineAudioContext;
  const decoded = await new Ctx(1, 1, TARGET_RATE).decodeAudioData(buffer);
  if (decoded.numberOfChannels === 1) return decoded.getChannelData(0);

  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c += 1) {
    const data = decoded.getChannelData(c);
    for (let i = 0; i < data.length; i += 1) mono[i] += data[i] / decoded.numberOfChannels;
  }
  return mono;
}

/** @returns {Promise<string>} transcribed text (may be empty) */
export async function transcribeBlob(blob, onProgress) {
  const transcriber = await loadModel(onProgress);
  const pcm = await blobToPcm(blob);
  if (!pcm.length) return '';
  const output = await transcriber(pcm, {
    task: 'transcribe',
    language: 'english',
    chunk_length_s: 30,
    return_timestamps: false,
  });
  return (output?.text || '').trim();
}
