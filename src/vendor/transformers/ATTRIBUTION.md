# Vendored: transformers.js

- `transformers.js` — @huggingface/transformers 3.8.1, `dist/transformers.min.js`
  (fully-bundled ESM build; the `.web` build externalises onnxruntime and can't
  run unbundled). Apache-2.0.
- `ort-wasm-simd-threaded.jsep.wasm` / `.mjs` — onnxruntime-web, shipped inside
  the same package. MIT.

Loaded only by `src/offscreen/whisper.js` for on-device tab-audio transcription.
`env.backends.onnx.wasm.wasmPaths` points here so nothing is fetched from a CDN.

Refresh: `npm i @huggingface/transformers@3` then copy
`dist/transformers.min.js` → `transformers.js` and the two `ort-wasm-*` files.
