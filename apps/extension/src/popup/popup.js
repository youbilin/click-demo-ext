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
  desktopStatus: document.getElementById('desktop-status'),
  pairDesktop: document.getElementById('pair-desktop-btn'),
  pairForm: document.getElementById('desktop-pair-form'),
  pairCode: document.getElementById('desktop-pair-code'),
  pushDesktop: document.getElementById('push-desktop-btn'),
  autoPushDesktop: document.getElementById('auto-push-desktop'),
  recent: document.getElementById('recent-recordings'),
};

let currentLang = detectLang();
let currentTheme = 'system';
let lastState = { recording: false, stepCount: 0 };
let lastUsage = null;
let bridgeConnected = false;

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
  if (els.pushDesktop) { els.pushDesktop.hidden = recording || !lastSessionId || !bridgeConnected; els.pushDesktop.textContent = currentLang === 'zh' ? '推送桌面端精剪' : 'Send to desktop Studio'; }
  if (els.pairDesktop) els.pairDesktop.textContent = currentLang === 'zh' ? '连接桌面端' : 'Connect desktop';
  document.getElementById('auto-push-desktop-label').textContent = currentLang === 'zh' ? '录完自动推送桌面端' : 'Send to desktop when finished';
  document.getElementById('desktop-pair-label').textContent = currentLang === 'zh' ? '粘贴桌面设置中的配对码' : 'Pairing code from desktop settings';
  document.getElementById('desktop-pair-submit').textContent = currentLang === 'zh' ? '配对' : 'Pair';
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
  const desktop = await messaging.send('DESKTOP_STATUS'); bridgeConnected = desktop.connected === true;
  els.desktopStatus.dataset.connected = String(bridgeConnected); els.desktopStatus.textContent = bridgeConnected ? (currentLang === 'zh' ? '● 桌面端已就绪' : '● Desktop ready') : (currentLang === 'zh' ? '○ 独立模式' : '○ Standalone');
  if (res?.settings) els.autoPushDesktop.checked = res.settings.desktopAutoPush === true;
  const list = await messaging.send('LIST_SESSIONS'); els.recent.replaceChildren();
  for (const session of (list.sessions || []).filter((row) => !row.archivedAt).slice(0, 2)) {
    if (!lastSessionId) lastSessionId = session.id;
    const row = document.createElement('div'); row.className = 'recent-recording'; const title = document.createElement('span'); title.textContent = session.title; row.append(title);
    const open = document.createElement('button'); open.type = 'button'; open.textContent = currentLang === 'zh' ? '轻版打开' : 'Open'; open.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL(`src/studio/studio.html?session=${encodeURIComponent(session.id)}`) })); row.append(open);
    if (bridgeConnected) { const push = document.createElement('button'); push.type = 'button'; push.textContent = currentLang === 'zh' ? '推桌面' : 'Send'; push.addEventListener('click', () => sendProject(session.id, push)); row.append(push); }
    els.recent.append(row);
  }
  render(lastState);
}

async function sendProject(id, button = els.pushDesktop) { button.disabled = true; try { const result = await messaging.send('PUSH_TO_DESKTOP', { id }); els.hint.textContent = result.ok ? (currentLang === 'zh' ? '已发送到桌面工作台' : 'Sent to desktop Studio') : result.message || 'Could not send project'; } finally { button.disabled = false; } }
els.pushDesktop?.addEventListener('click', () => sendProject(lastSessionId));
els.autoPushDesktop?.addEventListener('change', (event) => persistSetting('desktopAutoPush', event.target.checked));
els.pairDesktop?.addEventListener('click', () => { els.pairForm.hidden = !els.pairForm.hidden; if (!els.pairForm.hidden) els.pairCode.focus(); });
els.pairForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const granted = await chrome.permissions.request({ origins: ['http://127.0.0.1/*'] });
  if (!granted) { els.hint.textContent = currentLang === 'zh' ? '连接桌面端需要本机访问权限' : 'Local access is required to connect desktop Studio'; return; }
  const result = await messaging.send('PAIR_DESKTOP', { pairingCode: els.pairCode.value.trim() });
  if (result.ok) { els.pairCode.value = ''; els.pairForm.hidden = true; await refresh(); } else els.hint.textContent = result.message || 'Pairing failed';
});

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
