import { MAX_STEPS } from '../core/model.js';

const els = {
  status: document.getElementById('status'),
  hint: document.getElementById('hint'),
  badge: document.getElementById('badge'),
  meter: document.getElementById('meter'),
  meterFill: document.getElementById('meter-fill'),
  start: document.getElementById('start-btn'),
  stop: document.getElementById('stop-btn'),
  studio: document.getElementById('studio-btn'),
  autoRedact: document.getElementById('auto-redact'),
  captureFrames: document.getElementById('capture-frames'),
  storage: document.getElementById('storage'),
};

const messaging = {
  async send(type, extra = {}) {
    try {
      return await chrome.runtime.sendMessage({ type, ...extra });
    } catch (error) {
      return { ok: false, reason: 'worker_unreachable', message: String(error?.message || error) };
    }
  },
};

const UNRECORDABLE = /^(chrome|edge|about|devtools|view-source|chrome-extension):/i;

/**
 * Finds the tab the user actually means.
 *
 * `currentWindow` resolves to the popup's own window when the popup is opened as a
 * tab, and the install-time Studio tab can steal focus, so:
 *   1. scan normal windows for an active recordable tab,
 *   2. otherwise take the most recently used recordable tab anywhere,
 *   3. otherwise give up and let the UI explain why.
 */
async function findTargetTab() {
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []);
  const recordable = [];

  for (const win of windows) {
    for (const tab of win.tabs || []) {
      if (UNRECORDABLE.test(tab.url || '')) continue;
      recordable.push({ ...tab, windowFocused: Boolean(win.focused), activeInWindow: Boolean(tab.active) });
    }
  }

  const active = recordable.find((tab) => tab.activeInWindow && tab.windowFocused) || recordable.find((tab) => tab.activeInWindow);
  if (active) return active;
  if (recordable.length) {
    return recordable.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  }

  const [fallback] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return fallback && !UNRECORDABLE.test(fallback.url || '') ? fallback : null;
}

function formatBytes(bytes = 0) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function render(state) {
  const recording = Boolean(state?.recording);
  const count = state?.stepCount || 0;

  if (els.status) {
    els.status.textContent = recording ? `Recording — ${count} step${count === 1 ? '' : 's'}` : `Idle — ${count} step${count === 1 ? '' : 's'} captured`;
  }
  if (els.hint) {
    els.hint.textContent = recording
      ? 'Click through your app. Press Alt+Shift+R or Stop when finished.'
      : 'Click “Start recording”, then click through your app. Everything stays on this machine.';
  }
  if (els.badge) els.badge.hidden = !recording;
  if (els.start) els.start.hidden = recording;
  if (els.stop) els.stop.hidden = !recording;

  const ratio = Math.min(1, count / MAX_STEPS);
  if (els.meterFill) els.meterFill.style.width = `${ratio * 100}%`;
  if (els.meter) els.meter.setAttribute('aria-valuenow', String(count));
}

async function refresh() {
  const res = await messaging.send('GET_STATUS');
  if (res?.ok) {
    render(res);
    if (els.autoRedact && res.settings) els.autoRedact.checked = res.settings.autoRedact !== false;
    if (els.captureFrames && res.settings) els.captureFrames.checked = res.settings.captureFrames !== false;
  } else {
    render({ recording: false, stepCount: 0 });
    if (els.hint) els.hint.textContent = 'Reload the extension on chrome://extensions — the background worker is not responding.';
  }

  const usage = await messaging.send('STORAGE_USAGE');
  if (els.storage) {
    const count = usage?.ok ? usage.usage.sessions : 0;
    els.storage.textContent = usage?.ok
      ? `${count} demo${count === 1 ? '' : 's'} · ${formatBytes(usage.usage.bytes)}`
      : '';
  }
}

els.start?.addEventListener('click', async () => {
  els.start.disabled = true;
  try {
    const tab = await findTargetTab();
    if (!tab?.id) {
      if (els.hint) els.hint.textContent = 'Open a normal http(s) page first — browser-internal pages cannot be recorded.';
      return;
    }
    const res = await messaging.send('START_RECORDING', { tabId: tab.id });
    if (!res?.ok) {
      if (els.hint) {
        els.hint.textContent =
          res?.reason === 'inject_failed'
            ? 'Chrome blocked injection on this page (try reloading the tab first).'
            : 'Could not start recording. Reload the page and try again.';
      }
      return;
    }
    await refresh();
  } finally {
    els.start.disabled = false;
  }
});

els.stop?.addEventListener('click', async () => {
  els.stop.disabled = true;
  try {
    await messaging.send('STOP_RECORDING');
    await refresh();
    if (els.hint) els.hint.textContent = 'Saved locally. Open Studio to add blur regions and export.';
  } finally {
    els.stop.disabled = false;
  }
});

els.studio?.addEventListener('click', async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/studio/studio.html') });
  } catch {
    window.open(chrome.runtime.getURL('src/studio/studio.html'), '_blank');
  }
});

async function persistSetting(key, value) {
  await messaging.send('SET_SETTINGS', { patch: { [key]: value } });
}

els.autoRedact?.addEventListener('change', (event) => persistSetting('autoRedact', event.target.checked));
els.captureFrames?.addEventListener('change', (event) => persistSetting('captureFrames', event.target.checked));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.clickdemo_recording_state) {
    const next = changes.clickdemo_recording_state.newValue;
    if (next) render(next);
  }
});

refresh();
setInterval(refresh, 2000);
