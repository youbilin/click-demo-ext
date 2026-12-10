import { MAX_STEPS } from '../core/model.js';
import { applyI18n, detectLang, pluralS, t } from '../core/i18n.js';

const els = {
  status: document.getElementById('status'),
  elapsed: document.getElementById('elapsed-pill'),
  hint: document.getElementById('hint'),
  badge: document.getElementById('badge'),
  langBtn: document.getElementById('lang-btn'),
  themeBtn: document.getElementById('theme-btn'),
  meter: document.getElementById('meter'),
  meterFill: document.getElementById('meter-fill'),
  start: document.getElementById('start-btn'),
  pause: document.getElementById('pause-btn'),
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
  modeSmart: document.getElementById('mode-smart-btn'),
  modePresenter: document.getElementById('mode-presenter-btn'),
  presenterBar: document.getElementById('presenter-bar'),
  presenterStatus: document.getElementById('presenter-status'),
  presenterEnable: document.getElementById('presenter-enable-btn'),
  camCircle: document.getElementById('cam-circle'),
  camPreview: document.getElementById('cam-preview'),
  micDot: document.getElementById('mic-dot'),
  micBars: document.getElementById('mic-bars'),
};

let currentLang = detectLang();
let currentTheme = 'system';
let recordingMode = 'smart';
let lastState = { recording: false, paused: false, stepCount: 0, startedAt: 0 };
let lastUsage = null;
let bridgeConnected = false;
let mediaStream = null;
let audioCtx = null;
let meterRaf = 0;

function zh(en, zhText) {
  return currentLang === 'zh' ? zhText : en;
}

function formatClock(ms = 0) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function applyPopupTheme(mode = currentTheme) {
  const valid = mode === 'light' || mode === 'dark' ? mode : 'system';
  currentTheme = valid;
  const resolved = valid === 'system'
    ? (window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
    : valid;
  document.documentElement.dataset.theme = resolved;
  if (els.themeBtn) {
    els.themeBtn.textContent = valid === 'dark' ? '☾' : valid === 'light' ? '☀' : '◐';
    els.themeBtn.title = zh('Switch theme', '切换深浅外观');
  }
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

function stopPresenterPreview() {
  if (meterRaf) {
    cancelAnimationFrame(meterRaf);
    meterRaf = 0;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) track.stop();
    mediaStream = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  if (els.camPreview) els.camPreview.srcObject = null;
  els.camCircle?.classList.remove('is-live');
  els.micDot?.classList.remove('is-live');
  els.micBars?.querySelectorAll('span').forEach((bar) => bar.classList.remove('is-hot'));
}

async function startPresenterPreview() {
  if (mediaStream) {
    stopPresenterPreview();
    renderPresenterControls();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    if (els.presenterStatus) els.presenterStatus.textContent = zh('Media devices unavailable', '当前浏览器不支持摄像头预览');
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ video: { width: 160, height: 160 }, audio: true });
    if (els.camPreview) els.camPreview.srcObject = mediaStream;
    els.camCircle?.classList.add('is-live');
    els.micDot?.classList.add('is-live');
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (AudioContextCtor && mediaStream.getAudioTracks().length) {
      audioCtx = new AudioContextCtor();
      const source = audioCtx.createMediaStreamSource(mediaStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const bars = Array.from(els.micBars?.querySelectorAll('span') || []);
      const tick = () => {
        if (!audioCtx || !mediaStream) return;
        analyser.getByteFrequencyData(data);
        const level = data.reduce((sum, v) => sum + v, 0) / Math.max(1, data.length * 160);
        const activeCount = Math.min(bars.length, Math.round(level * bars.length * 1.4));
        bars.forEach((bar, index) => bar.classList.toggle('is-hot', index < activeCount));
        meterRaf = requestAnimationFrame(tick);
      };
      meterRaf = requestAnimationFrame(tick);
    }
  } catch {
    stopPresenterPreview();
    if (els.presenterStatus) els.presenterStatus.textContent = zh('Allow camera/mic in desktop or browser settings', '未授予摄像头/麦克风权限');
  }
  renderPresenterControls();
}

function renderPresenterControls() {
  const isPresenter = recordingMode === 'presenter';
  els.modeSmart?.classList.toggle('is-active', !isPresenter);
  els.modeSmart?.setAttribute('aria-selected', String(!isPresenter));
  els.modePresenter?.classList.toggle('is-active', isPresenter);
  els.modePresenter?.setAttribute('aria-selected', String(isPresenter));
  if (els.modeSmart) els.modeSmart.textContent = zh('Smart Steps', '智能步进');
  if (els.modePresenter) els.modePresenter.textContent = zh('Presenter', '出镜讲解');
  if (els.presenterBar) els.presenterBar.hidden = !isPresenter;
  if (els.presenterEnable) els.presenterEnable.textContent = mediaStream ? zh('Stop', '关闭') : zh('Test', '预览');
  if (els.presenterStatus && (!els.presenterStatus.textContent || /Camera|摄像头|出镜/.test(els.presenterStatus.textContent))) {
    els.presenterStatus.textContent = mediaStream
      ? zh('Camera & mic ready', '摄像头与麦克风就绪')
      : zh('Camera & mic ready for desktop ADR', '出镜讲解 · 推桌面端可分轨配音');
  }
}

window.addEventListener('unload', stopPresenterPreview);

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

function updateElapsed() {
  if (!els.elapsed) return;
  if (lastState.recording && lastState.startedAt) {
    els.elapsed.hidden = false;
    els.elapsed.textContent = lastState.paused
      ? zh('PAUSED', '已暂停')
      : formatClock(Date.now() - lastState.startedAt);
  } else {
    els.elapsed.hidden = true;
  }
}

function render(state) {
  lastState = state || { recording: false, paused: false, stepCount: 0, startedAt: 0 };
  const recording = Boolean(lastState.recording);
  const paused = Boolean(lastState.paused);
  const count = lastState.stepCount || 0;
  if (lastState.sessionId) lastSessionId = lastState.sessionId;

  if (els.status) {
    els.status.textContent = recording
      ? (paused ? zh(`Paused — ${count} step${pluralS(count)}`, `已暂停 — 已采集 ${count} 步`) : t(currentLang, 'popupRecording', { n: count, s: pluralS(count) }))
      : t(currentLang, 'popupIdle', { n: count, s: pluralS(count) });
  }
  if (els.hint) {
    els.hint.textContent = lastState.storageError
      || (!recording && lastState.recordingIntent ? t(currentLang, 'recordingHandoff_' + lastState.recordingIntent.kind) : recording ? t(currentLang, 'popupHintRec') : t(currentLang, 'popupHintIdle'));
  }
  if (els.cancelQueued) els.cancelQueued.hidden = recording || !lastState.recordingIntent;
  if (els.start) {
    els.start.textContent = t(currentLang, lastState.recordingIntent?.kind === 'continue' ? 'continueRecording' : lastState.recordingIntent?.kind === 'retake' ? 'retakeStep' : 'btnStartRec');
    els.start.hidden = recording;
  }
  if (els.pause) {
    els.pause.hidden = !recording;
    els.pause.textContent = paused ? zh('Resume', '继续') : zh('Pause', '暂停');
  }
  if (els.retry) els.retry.hidden = !lastState.pendingSave;
  if (els.badge) {
    els.badge.hidden = !recording;
    els.badge.textContent = paused ? 'PAUSE' : 'REC';
  }
  if (els.stop) els.stop.hidden = !recording;

  const ratio = Math.min(1, count / MAX_STEPS);
  if (els.meterFill) els.meterFill.style.width = `${ratio * 100}%`;
  if (els.meter) els.meter.setAttribute('aria-valuenow', String(count));
  if (els.pushDesktop) {
    els.pushDesktop.hidden = recording || !lastSessionId || !bridgeConnected;
    els.pushDesktop.textContent = zh('Send to desktop Studio', '推送桌面端精剪');
  }
  const autoPushLabel = document.getElementById('auto-push-desktop-label');
  if (autoPushLabel) autoPushLabel.textContent = zh('Send to desktop when finished', '录完自动推送桌面端');
  const pairLabel = document.getElementById('desktop-pair-label');
  if (pairLabel) pairLabel.textContent = zh('Pairing code from desktop settings', '粘贴桌面设置中的配对码');
  const pairSubmit = document.getElementById('desktop-pair-submit');
  if (pairSubmit) pairSubmit.textContent = zh('Pair', '配对');
  renderPresenterControls();
  updateElapsed();
}

async function refresh() {
  const res = await messaging.send('GET_STATUS');
  if (res?.ok) {
    if (res.settings?.lang) {
      currentLang = detectLang(res.settings.lang);
      applyI18n(document, currentLang);
    }
    if (res.settings?.recordingMode === 'presenter' || res.settings?.recordingMode === 'smart') {
      recordingMode = res.settings.recordingMode;
    }
    applyPopupTheme(res.settings?.theme || 'system');
    render(res);
    if (els.autoRedact && res.settings) els.autoRedact.checked = res.settings.autoRedact !== false;
    if (els.captureFrames && res.settings) els.captureFrames.checked = res.settings.captureFrames !== false;
  } else {
    render({ recording: false, paused: false, stepCount: 0 });
    if (els.hint) els.hint.textContent = t(currentLang, 'popupHintWorkerDown');
  }

  const usage = await messaging.send('STORAGE_USAGE');
  renderStorage(usage);
  const desktop = await messaging.send('DESKTOP_STATUS');
  bridgeConnected = desktop?.connected === true;
  if (els.desktopStatus) {
    els.desktopStatus.dataset.connected = String(bridgeConnected);
    els.desktopStatus.textContent = bridgeConnected
      ? zh('● Desktop ready', '● 桌面端已就绪')
      : zh('○ Standalone · Connect', '○ 独立模式 · 连接桌面端');
  }
  if (res?.settings && els.autoPushDesktop) els.autoPushDesktop.checked = res.settings.desktopAutoPush === true;
  const list = await messaging.send('LIST_SESSIONS');
  if (els.recent) {
    els.recent.replaceChildren();
    for (const session of (list?.sessions || []).filter((row) => !row.archivedAt).slice(0, 2)) {
      if (!lastSessionId) lastSessionId = session.id;
      const row = document.createElement('div');
      row.className = 'recent-recording';
      const title = document.createElement('span');
      title.textContent = session.title;
      row.append(title);
      const open = document.createElement('button');
      open.type = 'button';
      open.textContent = zh('Open', '轻版打开');
      open.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL(`src/studio/studio.html?session=${encodeURIComponent(session.id)}`) }));
      row.append(open);
      if (bridgeConnected) {
        const push = document.createElement('button');
        push.type = 'button';
        push.textContent = zh('Send', '推桌面');
        push.addEventListener('click', () => sendProject(session.id, push));
        row.append(push);
      }
      els.recent.append(row);
    }
  }
  render(lastState);
}

async function sendProject(id, button = els.pushDesktop) {
  if (!button) return;
  button.disabled = true;
  try {
    const result = await messaging.send('PUSH_TO_DESKTOP', { id });
    if (els.hint) {
      els.hint.textContent = result?.ok
        ? zh('Sent to desktop Studio', '已发送到桌面工作台')
        : result?.message || 'Could not send project';
    }
  } finally {
    button.disabled = false;
  }
}

els.pushDesktop?.addEventListener('click', () => sendProject(lastSessionId));
els.autoPushDesktop?.addEventListener('change', (event) => persistSetting('desktopAutoPush', event.target.checked));
els.pairDesktop?.addEventListener('click', () => {
  if (!els.pairForm) return;
  els.pairForm.hidden = !els.pairForm.hidden;
  if (!els.pairForm.hidden) els.pairCode?.focus();
});
els.pairForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const granted = await chrome.permissions.request({ origins: ['http://127.0.0.1/*'] });
  if (!granted) {
    if (els.hint) els.hint.textContent = zh('Local access is required to connect desktop Studio', '连接桌面端需要本机访问权限');
    return;
  }
  const result = await messaging.send('PAIR_DESKTOP', { pairingCode: els.pairCode.value.trim() });
  if (result?.ok) {
    els.pairCode.value = '';
    els.pairForm.hidden = true;
    await refresh();
  } else if (els.hint) {
    els.hint.textContent = result?.message || 'Pairing failed';
  }
});

els.modeSmart?.addEventListener('click', () => {
  recordingMode = 'smart';
  stopPresenterPreview();
  renderPresenterControls();
  persistSetting('recordingMode', 'smart');
});
els.modePresenter?.addEventListener('click', () => {
  recordingMode = 'presenter';
  renderPresenterControls();
  persistSetting('recordingMode', 'presenter');
});
els.presenterEnable?.addEventListener('click', () => { void startPresenterPreview(); });

els.themeBtn?.addEventListener('click', async () => {
  const next = currentTheme === 'system' ? 'dark' : currentTheme === 'dark' ? 'light' : 'system';
  applyPopupTheme(next);
  await persistSetting('theme', next);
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

els.pause?.addEventListener('click', async () => {
  els.pause.disabled = true;
  try {
    await messaging.send(lastState.paused ? 'RESUME_RECORDING' : 'PAUSE_RECORDING');
    await refresh();
  } finally {
    els.pause.disabled = false;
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
  } finally {
    els.retry.disabled = false;
  }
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

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'session' && changes.clickdemo_recording_state) {
    const next = changes.clickdemo_recording_state.newValue;
    if (next) render(next);
  }
});

applyPopupTheme('system');
applyI18n(document, currentLang);
refresh();
setInterval(refresh, 5000);
setInterval(updateElapsed, 1000);
