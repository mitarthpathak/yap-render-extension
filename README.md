# Yap & Render — Chrome / Edge extension (Manifest V3)

Live **speech → Indian Sign Language** on any tab. A 3D avatar signs in an
always‑on‑top **Document Picture‑in‑Picture** window while you browse, watch a
video, or sit in a meeting.

This folder is a self‑contained MV3 extension. It **reuses the web app's logic**
(`yap-render-main/`) — the ISL gloss engine, the sign dictionary and the Three.js
avatar — extracted into framework‑agnostic modules under `src/core/`.

---

## What it actually does (and an important note on the pipeline)

The brief asked for a "Groq gloss‑conversion call" routed through a Vercel
serverless endpoint. **The web app has no such thing.** Its pipeline is 100 %
client‑side and needs no API key:

| Stage | Web app | This extension |
|---|---|---|
| Speech → text (mic) | `webkitSpeechRecognition` (Web Speech API, mic only) | same, in the offscreen document |
| Speech → text (tab audio) | — | **on-device Whisper** (transformers.js / ONNX Runtime WASM), `src/offscreen/whisper.js` |
| Text → ISL gloss | `components/avatar/textToGloss.js` — deterministic JS, **no AI/Groq** | reused verbatim (`src/core/textToGloss.js`) |
| Gloss → sign lookup | `components/avatar/glossDictionary.js` + `SUPPORTED_SIGNS` | reused verbatim |
| Sign → animation | `AvatarPlayer.tsx` (Three.js bone‑delta state machine) | ported to `src/core/signEngine.js` (no React) |
| Fallback | fingerspelling with the A–Z tables | same, with an on‑screen indicator |

So **both mic and tab-audio modes work with zero configuration and zero keys.**
Mic is instant; tab audio downloads a ~50 MB Whisper model from the Hugging Face
CDN on first use (cached afterwards, then fully offline) and runs a few seconds
behind live. An optional custom STT endpoint can still be set in the popup.

---

## Folder structure

```
extension/
  manifest.json               MV3: activeTab, scripting, storage, tabCapture, offscreen
  src/
    core/                     ← framework-agnostic, shared with the Next.js app
      signEngine.js            port of AvatarPlayer.tsx (Three.js + queue + state machine)
      pipeline.js              analyzePhrase(): text -> gloss tokens -> per-token plan
      textToGloss.js           (verbatim copy from the app)
      glossDictionary.js       (verbatim copy)
      animations/              (verbatim copy: Words/*, Alphabets/*, defaultPose)
      index.js
    background/
      service-worker.js        coordination, tabCapture stream id, offscreen lifecycle, hotkeys
    offscreen/
      offscreen.html/.js       mic (Web Speech) + tab-audio capture & passthrough
      whisper.js               on-device STT for tab audio (transformers.js)
    content/
      content.js/.css          floating launcher button, opens & hosts the PiP window
    popup/
      popup.html/.js/.css      on/off toggle + settings + "grant mic access"
    permission/
      permission.html/.js      dedicated tab for the one-time mic grant (a popup
                               can't host it — the prompt closes the popup)
    pip/
      pip.html/.js/.css        the PiP UI: avatar, captions, controls, fingerspell indicator
    common/
      messages.js              message-type contract
      settings.js              chrome.storage wrapper + defaults
    vendor/
      three.module.js, three.core.js, addons/…   Three.js r0.185 (from the app's node_modules)
      transformers/            transformers.js + ONNX Runtime WASM (~22 MB), for whisper.js
    assets/
      models/ybot.glb, models/brunette.glb        (from the app's public/models)
      icons/
  scripts/
    make-icons.mjs   sync-core.mjs   check.mjs
```

No build step. Everything is native ES modules. `three` is imported by relative
path (`src/core/signEngine.js` and the vendored addons point straight at
`src/vendor/three.module.js`) — MV3's default page CSP (`script-src 'self'`)
blocks inline **and** external import maps, so a bare `three` specifier never
resolves inside the extension. `scripts/fix-vendor-imports.mjs` re-applies the
relative paths after re-vendoring Three.js.

---

## Load it unpacked (local testing)

1. Open **`chrome://extensions`** (or `edge://extensions`).
2. Turn on **Developer mode** (top‑right).
3. Click **Load unpacked** and select this **`extension/`** folder.
4. The Yap & Render icon appears in the toolbar. Pin it.
5. Open a normal **http/https** page that has sound — e.g. a YouTube video.
6. Click the toolbar icon → the popup opens:
   - Click **Grant microphone access** once. It opens a dedicated tab (the
     Chrome prompt closes the popup, which would abort the request) — click
     **Allow microphone** there, then close the tab. The grant is per
     extension-origin, so the offscreen document and Web Speech API reuse it
     with no per-site prompt.
   - Flip the big toggle **on**.
7. A **"Sign"** button appears on the page (bottom‑right, draggable). Click it —
   or just click anywhere on the page if *Open sign window automatically* is on.
   The Picture‑in‑Picture window opens with the avatar.
8. Speak. The avatar signs; captions and the gloss breakdown show at the bottom.

**Requirements:** Chrome or Edge **116+** (Document Picture‑in‑Picture API).
Firefox/Safari are not supported and there is no polyfill (by design).

### Hotkeys
| Action | Default |
|---|---|
| Toggle on/off for the tab | `Alt+Shift+Y` |
| Pause / resume signing | `Alt+Shift+P` |
| Mute / unmute audio input | `Alt+Shift+M` |

Rebind at `chrome://extensions/shortcuts`.

### Controls in the PiP window
Pause · Mute · switch avatar (Default / Human) · reset to rest pose · sign‑speed
slider · opacity slider · captions (CC) toggle. The window itself is dragged and
resized like any OS window; its size is remembered.

---

## Audio sources

**Microphone (default).** Web Speech API runs in the offscreen document (extension
origin — grant the mic once and it is reused with no per‑site prompt), exactly
like the web app's "Live" mode. Finalised speech chunks are converted to gloss
and queued on the avatar. Nothing server‑side.

**Tab audio.** `chrome.tabCapture` streams the tab's audio to a hidden offscreen
document, which replays it (so you still hear the tab) and records it in ~6 s
chunks, transcribed by an on‑device Whisper model. See below.

Switch source in the popup. Mic mode needs the one‑time mic grant (popup button →
opens a tab → **Allow**); tab mode needs neither the mic nor any key.

---

## Tab‑audio transcription — on‑device Whisper

The Web Speech API only transcribes the **default microphone**; it can't take an
arbitrary `MediaStream`. So captured tab audio is transcribed **on the device**
instead: `src/offscreen/whisper.js` runs `onnx-community/whisper-base` (int8) via
transformers.js on ONNX Runtime WASM. The offscreen document records ~6 s chunks,
decodes each to 16 kHz mono, and feeds it to the model; the text is broadcast as
`MSG.TRANSCRIPT` like mic output.

- **First use** downloads ~50 MB of model files from the Hugging Face CDN
  (`host_permissions` covers `huggingface.co` / `*.hf.co`). transformers.js caches
  them in the browser's Cache storage, so later runs are **fully offline**.
- The library + ONNX Runtime WASM are vendored in `src/vendor/transformers/`
  (~22 MB) — `env.backends.onnx.wasm.wasmPaths` points there so nothing loads
  from a CDN. `wasm-unsafe-eval` is already in Chrome's default MV3 page CSP.
- Runs a few seconds behind live and drops a chunk if the previous one is still
  decoding (WASM int8 whisper-base ≈ 0.5–1× real time). Accuracy is good for
  clear speech; **mic mode is still the low-latency path.**

### Optional: offload to your own endpoint

Set **Settings → Tab‑audio speech‑to‑text endpoint** to a URL that accepts
`multipart/form-data` (`file=<blob>`) and returns JSON `{ "text": "..." }`
(Whisper‑style). When set, chunks are POSTed there instead of running locally —
e.g. a Groq `whisper-large-v3` proxy for higher accuracy. Leave it blank to use
the built‑in model.

---

## What needs a value only you can provide

**Nothing.** Mic mode, tab‑audio mode, gloss, avatar, fingerspelling and captions
all work with no keys and no server. The optional STT endpoint above is the only
place a URL of yours would go, and only if you want to offload transcription.

---

## Reusing `src/core/` from the Next.js app

`src/core/` is written to be framework‑agnostic. `signEngine.js` is a drop‑in
replacement for the imperative half of `AvatarPlayer.tsx`; the app's component
could become a thin React wrapper:

```tsx
const engine = new SignEngine(canvasRef.current, {
  model, speed, modelUrls: { default: '/models/ybot.glb', human: '/models/brunette.glb' },
  onState: setAvatarState,
});
// engine.enqueue(phrase, { append: liveMode }); engine.stop(); engine.reset();
```

Per the brief, **the existing Next.js app was left untouched.** `textToGloss.js`,
`glossDictionary.js` and `animations/` here are byte‑for‑byte copies; run
`npm run sync-core` to refresh them from `../yap-render-main`.

---

## Dev scripts

```
npm run check       # JSON + JS syntax preflight for every source file
npm run icons       # regenerate toolbar icons
npm run sync-core    # re-copy shared logic + models from ../yap-render-main
```

---

## Known limitations

- **Chromium only.** Document PiP is Chrome/Edge 116+. No fallback path.
- **Web Speech API in an offscreen document.** Needs Chrome 116+ with the
  offscreen `USER_MEDIA` reason. If recognition never starts, grant the mic from
  the popup and toggle the extension off/on; the PiP status line reports the
  error.
- **Strict‑CSP sites.** The PiP renderer is an extension iframe
  (`web_accessible_resources`), which Chrome exempts from page CSP, but a few
  hardened sites may still block it. Try on a normal page first.
- **Tab‑audio latency.** ~6 s chunks → captions lag the audio by a few seconds.
  This is inherent to chunked cloud STT; mic mode is near‑real‑time.
- **Sign coverage.** Same vocabulary as the web app (~150 word signs + A–Z
  fingerspelling). Unknown words are fingerspelled and flagged.
