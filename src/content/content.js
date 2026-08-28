/**
 * Yap & Render — content script.
 *
 * Runs in the page (classic script, not a module). Responsibilities:
 *   - draw a draggable floating launcher button
 *   - open / close the Document Picture-in-Picture window (needs a user gesture,
 *     so it happens on a click or the first interaction after being armed)
 *   - inside that window, mount the extension's PiP page in an iframe
 *   - relay open/close lifecycle to the service worker
 *
 * All rendering, captions, speech recognition and the 3D avatar live in
 * src/pip/pip.html (an extension page) — not here.
 */

(() => {
  if (window.__yapRenderContentLoaded) return;
  window.__yapRenderContentLoaded = true;

  const MSG = {
    PIP_OPENED: 'pip-opened',
    PIP_CLOSED: 'pip-closed',
    CONTENT_READY: 'content-ready',
    SHOW_LAUNCHER: 'show-launcher',
    HIDE_LAUNCHER: 'hide-launcher',
    OPEN_PIP: 'open-pip',
    CLOSE_PIP: 'close-pip',
    SET_ENABLED: 'set-enabled',
  };
  const POS_KEY = 'yapRender.launcherPos';
  const BOUNDS_KEY = 'yapRender.pipBounds';
  const PIP_SUPPORTED = 'documentPictureInPicture' in window;

  // After the extension is reloaded/updated this old content script keeps
  // running in the page; every chrome.* call then throws "Extension context
  // invalidated". Swallow it (and drop the stale launcher) instead of spamming
  // the console.
  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      removeLauncher();
    }
  }

  let launcher = null;
  let pipWindow = null;
  let armDismissed = false;
  let pendingAutoOpen = false;
  let opening = false;
  let dragMoved = false;
  let autoOpenCleanup = null;

  // --- launcher button -------------------------------------------------

  function createLauncher() {
    if (launcher) return;
    launcher = document.createElement('div');
    launcher.className = 'yr-launcher';
    launcher.setAttribute('role', 'button');
    launcher.setAttribute('tabindex', '0');
    launcher.setAttribute('aria-label', 'Open Yap & Render sign-language window');
    launcher.innerHTML = `
      <span class="yr-launcher__mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12"/>
          <path d="M11 12V4.5a1.5 1.5 0 0 1 3 0V12"/>
          <path d="M14 12.5V6.5a1.5 1.5 0 0 1 3 0V13"/>
          <path d="M17 13V9a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-2a7 7 0 0 1-6.3-4l-2.3-4.6a1.6 1.6 0 0 1 2.8-1.5L8 15"/>
        </svg>
      </span>
      <span class="yr-launcher__label">Sign</span>
      <span class="yr-launcher__close" aria-label="Turn off Yap &amp; Render">&times;</span>`;

    launcher.addEventListener('click', (event) => {
      if (event.target.classList.contains('yr-launcher__close')) {
        send({ type: MSG.SET_ENABLED, enabled: false });
        return;
      }
      if (dragMoved) return;
      togglePip();
    });
    launcher.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); togglePip(); }
    });
    makeDraggable(launcher);
    (document.body || document.documentElement).appendChild(launcher);

    try {
      chrome.storage.local.get(POS_KEY, (stored) => {
        const pos = stored[POS_KEY];
        if (pos && launcher) {
          launcher.style.left = pos.left;
          launcher.style.top = pos.top;
          launcher.style.right = 'auto';
          launcher.style.bottom = 'auto';
        }
      });
    } catch { /* storage unavailable */ }
  }

  function removeLauncher() {
    launcher?.remove();
    launcher = null;
  }

  function setLauncherActive(active) {
    if (!launcher) return;
    launcher.classList.toggle('yr-launcher--active', active);
    launcher.querySelector('.yr-launcher__label').textContent = active ? 'Signing' : 'Sign';
  }

  function makeDraggable(el) {
    let startX = 0; let startY = 0; let originLeft = 0; let originTop = 0; let dragging = false;
    el.addEventListener('pointerdown', (event) => {
      if (event.target.classList.contains('yr-launcher__close')) return;
      dragging = true; dragMoved = false;
      startX = event.clientX; startY = event.clientY;
      const rect = el.getBoundingClientRect();
      originLeft = rect.left; originTop = rect.top;
      el.setPointerCapture(event.pointerId);
    });
    el.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) dragMoved = true;
      const left = Math.max(4, Math.min(window.innerWidth - el.offsetWidth - 4, originLeft + dx));
      const top = Math.max(4, Math.min(window.innerHeight - el.offsetHeight - 4, originTop + dy));
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    });
    el.addEventListener('pointerup', (event) => {
      dragging = false;
      try { el.releasePointerCapture(event.pointerId); } catch { /* noop */ }
      if (dragMoved) {
        try { chrome.storage.local.set({ [POS_KEY]: { left: el.style.left, top: el.style.top } }); } catch { /* noop */ }
      }
      setTimeout(() => { dragMoved = false; }, 0);
    });
  }

  // --- Document Picture-in-Picture -----------------------------------

  async function openPip() {
    if (pipWindow || opening) return;
    if (!PIP_SUPPORTED) { flashLauncher('Needs Chrome / Edge 116+'); return; }
    opening = true;
    clearAutoOpen();

    let bounds = {};
    try {
      const stored = await chrome.storage.local.get(BOUNDS_KEY);
      bounds = stored[BOUNDS_KEY] || {};
    } catch { /* defaults */ }

    try {
      pipWindow = await window.documentPictureInPicture.requestWindow({
        width: bounds.width || 380,
        height: bounds.height || 500,
      });
    } catch {
      opening = false;
      flashLauncher('Click to open');
      return;
    }

    const doc = pipWindow.document;
    doc.documentElement.style.cssText = 'margin:0;height:100%';
    doc.body.style.cssText = 'margin:0;height:100%;background:#0e0f13;overflow:hidden';
    doc.title = 'Yap & Render';

    const iframe = doc.createElement('iframe');
    iframe.src = chrome.runtime.getURL('src/pip/pip.html');
    iframe.allow = 'microphone; camera; autoplay';
    iframe.style.cssText = 'border:0;width:100%;height:100%;display:block';
    doc.body.appendChild(iframe);

    pipWindow.addEventListener('pagehide', handlePipClosed, { once: true });
    let saveTimer = 0;
    pipWindow.addEventListener('resize', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          chrome.storage.local.set({ [BOUNDS_KEY]: { width: pipWindow?.innerWidth, height: pipWindow?.innerHeight } });
        } catch { /* noop */ }
      }, 400);
    });

    opening = false;
    setLauncherActive(true);
    send({ type: MSG.PIP_OPENED });
  }

  function handlePipClosed() {
    pipWindow = null;
    opening = false;
    setLauncherActive(false);
    send({ type: MSG.PIP_CLOSED });
  }

  function closePip() {
    clearAutoOpen();
    if (pipWindow) {
      try { pipWindow.close(); } catch { /* already gone */ }
      handlePipClosed();
    }
  }

  function togglePip() {
    if (pipWindow) closePip();
    else openPip();
  }

  function flashLauncher(text) {
    if (!launcher) return;
    const label = launcher.querySelector('.yr-launcher__label');
    const original = label.textContent;
    label.textContent = text;
    launcher.classList.add('yr-launcher--flash');
    setTimeout(() => {
      if (label) label.textContent = original;
      launcher?.classList.remove('yr-launcher--flash');
    }, 2200);
  }

  // Auto-open needs a user gesture: open on the next interaction with the page.
  function armAutoOpen() {
    if (pipWindow || armDismissed || pendingAutoOpen) return;
    pendingAutoOpen = true;
    const handler = (event) => {
      // Let the launcher's own click handler own that path.
      if (launcher && launcher.contains(event.target)) { clearAutoOpen(); return; }
      clearAutoOpen();
      openPip();
    };
    window.addEventListener('pointerdown', handler, true);
    window.addEventListener('keydown', handler, true);
    autoOpenCleanup = () => {
      window.removeEventListener('pointerdown', handler, true);
      window.removeEventListener('keydown', handler, true);
      pendingAutoOpen = false;
      autoOpenCleanup = null;
    };
  }

  function clearAutoOpen() {
    autoOpenCleanup?.();
  }

  // --- messaging ----------------------------------------------------

  chrome.runtime.onMessage.addListener((message) => {
    switch (message?.type) {
      case MSG.SHOW_LAUNCHER:
        armDismissed = false;
        createLauncher();
        // Re-sync the service worker if it restarted while the window was open.
        if (pipWindow) send({ type: MSG.PIP_OPENED });
        break;
      case MSG.HIDE_LAUNCHER:
        armDismissed = true;
        clearAutoOpen();
        removeLauncher();
        break;
      case MSG.OPEN_PIP:
        if (!pipWindow) armAutoOpen();
        break;
      case MSG.CLOSE_PIP:
        closePip();
        break;
      default:
        break;
    }
    return false;
  });

  window.addEventListener('pagehide', () => closePip());
  send({ type: MSG.CONTENT_READY });
})();
