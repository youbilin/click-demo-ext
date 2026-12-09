import { MAX_STEPS } from '../core/model.js';
import { applyI18n, detectLang, pluralS, t } from '../core/i18n.js';

const els = {
  status: document.getElementById('status'),
  hint: document.getElementById('hint'),
  badge: document.getElementById('badge'),
  langBtn: document.getElementById('lang-btn'),
  meter: document.getElementById('meter'),
  meterFill: document.getElementById('meter-fill'),
  start: document.getElementById('start-btn'),
  stop: document.getElementById('stop-btn'),
  retry: document.getElementById('retry-btn'),
  studio: document.getElementById('studio-btn'),
  cancelQueued: document.getElementById('cancel-queued-btn'),
  autoRedact: document.getElementById('auto-redact'),
  captureFrames: document.getElementById('capture-frames'),
  storage: document.getElementById('storage'),
};

let currentLang = detectLang();
let currentTheme = 'system';
let lastState = { recording: false, stepCount: 0 };
let lastUsage = null;

function applyPopupTheme(mode = currentTheme) {
  const valid = mode === 'light' || mode === 'dark' ? mode : 'system';
  currentTheme = valid;
  const resolved = valid === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : valid;
  document.documentElement.dataset.theme = resolved;
}

window.matchMedia?.('(prefers-color-scheme: light)').addEventListener?.('change', () => {
  if (currentTheme === 'system') applyPopupTheme('system');
});

function setLang(lang) {
  currentLang = detectLang(lang);
  applyI18n(document, currentLang);
  render(lastState);
  renderStorage(lastUsage);
}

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

let lastSessionId = null;

/**
 * Finds the tab the user actually means.
 *
 * With activeTab-only permissions, `tabs.query({ active: true, currentWindow: true })`
 * is always the tab granted to the action popup and always exposes its URL.
 * When the popup is opened as a standalone tab (e.g. during development), fall
 * back to scanning normal windows for a recordable tab.
 */
async function findTargetTab() {
  const [current] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  if (current?.id && current.url && !UNRECORDABLE.test(current.url)) {
    return current;
  }

  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []);
  const recordable = [];

  for (const win of windows) {
    for (const tab of win.tabs || []) {
      if (!tab.url || UNRECORDABLE.test(tab.url)) continue;
      recordable.push({ ...tab, windowFocused: Boolean(win.focused), activeInWindow: Boolean(tab.active) });
    }
  }

  const active = recordable.find((tab) => tab.activeInWindow && tab.windowFocused) || recordable.find((tab) => tab.activeInWindow);
  if (active) return active;
  if (recordable.length) {
    return recordable.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  }

  const [fallback] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  return fallback && fallback.url && !UNRECORDABLE.test(fallback.url) ? fallback : null;
}

function formatBytes(bytes = 0) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function renderStorage(usage) {
  lastUsage = usage;
  if (!els.storage) return;
  if (!usage?.ok) {
    els.storage.textContent = '';
    return;
  }
  const count = usage.usage.sessions || 0;
  els.storage.textContent = `${t(currentLang, 'demosCount', { n: count, s: pluralS(count) })} · ${formatBytes(usage.usage.bytes)}`;
}

function render(state) {
  lastState = state || { recording: false, stepCount: 0 };
  const recording = Boolean(lastState.recording);
  const count = lastState.stepCount || 0;
  if (lastState.sessionId) lastSessionId = lastState.sessionId;

  if (els.status) {
    els.status.textContent = recording
      ? t(currentLang, 'popupRecording', { n: count, s: pluralS(count) })
      : t(currentLang, 'popupIdle', { n: count, s: pluralS(count) });
  }
  if (els.hint) {
    els.hint.textContent = lastState.storageError || (!recording && lastState.recordingIntent ? t(currentLang, 'recordingHandoff_' + lastState.recordingIntent.kind) : recording ? t(currentLang, 'popupHintRec') : t(currentLang, 'popupHintIdle'));
  }
  if (els.cancelQueued) els.cancelQueued.hidden = recording || !lastState.recordingIntent;
  if (els.start) els.start.textContent = t(currentLang, lastState.recordingIntent?.kind === 'continue' ? 'continueRecording' : lastState.recordingIntent?.kind === 'retake' ? 'retakeStep' : 'btnStartRec');
  if (els.retry) els.retry.hidden = !lastState.pendingSave;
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
    if (res.settings?.lang) {
      currentLang = detectLang(res.settings.lang);
      applyI18n(document, currentLang);
    }
    applyPopupTheme(res.settings?.theme || 'system');
    render(res);
    if (els.autoRedact && res.settings) els.autoRedact.checked = res.settings.autoRedact !== false;
    if (els.captureFrames && res.settings) els.captureFrames.checked = res.settings.captureFrames !== false;
  } else {
    render({ recording: false, stepCount: 0 });
    if (els.hint) els.hint.textContent = t(currentLang, 'popupHintWorkerDown');
  }

  const usage = await messaging.send('STORAGE_USAGE');
  renderStorage(usage);
}

els.langBtn?.addEventListener('click', async () => {
  const next = currentLang === 'zh' ? 'en' : 'zh';
  setLang(next);
  await persistSetting('lang', next);
});

els.start?.addEventListener('click', async () => {
  els.start.disabled = true;
  try {
    const tab = await findTargetTab();
    if (!tab?.id) {
      if (els.hint) els.hint.textContent = t(currentLang, 'popupHintNoTab');
      return;
    }
    const res = await messaging.send('START_RECORDING', { tabId: tab.id });
    if (!res?.ok) {
      if (els.hint) {
        els.hint.textContent =
          res?.message || (res?.reason === 'inject_failed'
            ? t(currentLang, 'popupHintInjectFail')
            : t(currentLang, 'popupHintStartFail'));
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
    const res = await messaging.send('STOP_RECORDING');
    if (res?.sessionId) lastSessionId = res.sessionId;
    await refresh();
    if (els.hint) {
      const count = res?.stepCount || 0;
      els.hint.textContent = !res?.ok ? (res?.message || t(currentLang, 'saveFailed')) : res?.discarded
        ? t(currentLang, 'popupHintDiscarded')
        : t(currentLang, 'popupHintSaved', { n: count, s: pluralS(count) });
    }
  } finally {
    els.stop.disabled = false;
  }
});

els.retry?.addEventListener('click', async () => {
  els.retry.disabled = true;
  try {
    const res = await messaging.send('RETRY_RECORDING_SAVE');
    await refresh();
    if (!res?.ok && els.hint) els.hint.textContent = res?.message || t(currentLang, 'saveFailed');
  } finally { els.retry.disabled = false; }
});

els.studio?.addEventListener('click', async () => {
  const target = lastSessionId
    ? `src/studio/studio.html?session=${encodeURIComponent(lastSessionId)}`
    : 'src/studio/studio.html';
  const url = chrome.runtime.getURL(target);
  try {
    await chrome.tabs.create({ url });
  } catch {
    window.open(url, '_blank');
  }
});

els.cancelQueued?.addEventListener('click', async () => {
  await messaging.send('CANCEL_QUEUED_RECORDING');
  await refresh();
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

applyPopupTheme('system');
applyI18n(document, currentLang);
refresh();
setInterval(refresh, 5000);
