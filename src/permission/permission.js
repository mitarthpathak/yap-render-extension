/**
 * Standalone microphone-permission page.
 *
 * The popup can't host this: the moment Chrome shows its permission prompt the
 * popup loses focus and closes, which aborts getUserMedia with "Permission
 * dismissed". A normal tab stays alive through the prompt, so the grant sticks.
 * Permission is per-origin, so once allowed here the offscreen document and the
 * Web Speech API (both chrome-extension://<id>) inherit it silently.
 */

const button = document.getElementById('allow');
const msg = document.getElementById('msg');

function show(text, kind) {
  msg.textContent = text;
  msg.className = 'msg' + (kind ? ' ' + kind : '');
}

button.addEventListener('click', async () => {
  button.disabled = true;
  show('Waiting for your choice…');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    try { await chrome.storage.local.set({ 'yapRender.micGranted': true }); } catch { /* noop */ }
    show('Microphone enabled ✓  You can close this tab.', 'ok');
    setTimeout(() => { try { window.close(); } catch { /* noop */ } }, 1800);
  } catch (error) {
    button.disabled = false;
    const name = error && error.name;
    if (name === 'NotAllowedError') {
      show('Blocked. Click the camera/mic icon in the address bar, allow the microphone, then try again.', 'err');
    } else if (name === 'NotFoundError') {
      show('No microphone found on this device.', 'err');
    } else {
      show(`Could not get the microphone: ${error && error.message ? error.message : error}`, 'err');
    }
  }
});
