const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const el = {
  capsule: document.getElementById('capsule'),
  dragGrip: document.getElementById('drag-grip'),
  stepBadge: document.getElementById('step-badge'),
  snapBtn: document.getElementById('snap-btn'),
  snapLabel: document.getElementById('snap-label'),
  undoBtn: document.getElementById('undo-btn'),
  undoLabel: document.getElementById('undo-label'),
  pauseBtn: document.getElementById('pause-btn'),
  pauseIcon: document.getElementById('pause-icon'),
  pauseLabel: document.getElementById('pause-label'),
  stopBtn: document.getElementById('stop-btn'),
  stopLabel: document.getElementById('stop-label'),
};

const COPY = {
  zh: {
    step: (n) => `${n} 步`,
    snap: '补拍',
    undo: '撤回',
    pause: '暂停',
    resume: '继续',
    stop: '停止',
  },
  en: {
    step: (n) => `${n} step${n === 1 ? '' : 's'}`,
    snap: 'Snap',
    undo: 'Undo',
    pause: 'Pause',
    resume: 'Resume',
    stop: 'Stop',
  },
};

let lang = /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
let paused = false;
let stepCount = 0;
let initialStepCount = 0;
let flashTimer = 0;
let canRetry = false;
let saveMessage = '';
let isVideoMode = false;

function formatElapsed(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function applyLocale() {
  const c = COPY[lang] || COPY.en;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  el.capsule.setAttribute('aria-label', lang === 'zh' ? '录制控制' : 'Recording controls');
  if (el.snapLabel) el.snapLabel.textContent = c.snap;
  if (el.undoLabel) el.undoLabel.textContent = c.undo;
  if (el.stopLabel) el.stopLabel.textContent = c.stop;
}

function render() {
  const c = COPY[lang] || COPY.en;
  el.stepBadge.textContent = canRetry
    ? (lang === 'zh' ? '保存失败' : 'Save failed')
    : isVideoMode
      ? formatElapsed(stepCount)
      : c.step(stepCount);
  el.capsule.title = saveMessage;
  el.capsule.classList.toggle('is-paused', paused);
  el.capsule.classList.toggle('is-save-failed', canRetry);
  if (el.pauseLabel) el.pauseLabel.textContent = canRetry ? (lang === 'zh' ? '重试保存' : 'Retry save') : paused ? c.resume : c.pause;
  if (el.pauseIcon) {
    el.pauseIcon.innerHTML = paused
      ? '<polygon points="6.5,4.5 16,10 6.5,15.5"/>'
      : '<rect x="5" y="4.5" width="3.2" height="11" rx="1"/><rect x="11.8" y="4.5" width="3.2" height="11" rx="1"/>';
  }
  if (el.undoBtn) el.undoBtn.disabled = isVideoMode || stepCount <= initialStepCount;
  if (el.snapBtn) el.snapBtn.disabled = isVideoMode || canRetry;
  if (el.undoBtn && canRetry) el.undoBtn.disabled = true;
}

function flashCapture() {
  el.capsule.classList.add('is-flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.capsule.classList.remove('is-flash'), 260);
}

el.dragGrip.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  invoke?.('desktop_start_hud_drag').catch(() => {});
});

el.snapBtn.addEventListener('click', () => {
  invoke?.('desktop_capture_result_step').catch(() => {});
});

el.undoBtn?.addEventListener('click', () => {
  if (stepCount <= initialStepCount || canRetry) return;
  invoke?.('desktop_undo_last_step').catch(() => {});
});

el.pauseBtn.addEventListener('click', async () => {
  const cmd = canRetry || paused ? 'desktop_resume_recording' : 'desktop_pause_recording';
  const res = await invoke?.(cmd).catch(() => null);
  if (res?.ok && res.snapshot) {
    paused = Boolean(res.snapshot.paused);
    canRetry = Boolean(res.snapshot.canRetry);
    saveMessage = res.snapshot.message || '';
    stepCount = Number(res.snapshot.stepCount) || stepCount;
    initialStepCount = Number(res.snapshot.initialStepCount) || 0;
    render();
  }
});

el.stopBtn.addEventListener('click', () => {
  invoke?.('desktop_stop_recording').catch(() => {});
});

async function boot() {
  const [settingsRes, statusRes] = await Promise.all([
    invoke?.('workspace_get_settings').catch(() => null),
    invoke?.('desktop_get_recording_status').catch(() => null),
  ]);
  if (settingsRes?.ok && (settingsRes.settings?.lang === 'en' || settingsRes.settings?.lang === 'zh')) {
    lang = settingsRes.settings.lang;
  }
  document.documentElement.dataset.theme = settingsRes?.settings?.theme || 'system';
  applyLocale();
  if (statusRes?.ok && statusRes.snapshot) {
    paused = Boolean(statusRes.snapshot.paused);
    canRetry = Boolean(statusRes.snapshot.canRetry);
    saveMessage = statusRes.snapshot.message || '';
    isVideoMode = String(statusRes.snapshot.captureMode || '').startsWith('video:');
    stepCount = Number(statusRes.snapshot.stepCount) || 0;
    initialStepCount = Number(statusRes.snapshot.initialStepCount) || 0;
  }
  render();

  listen?.('clickdemo://step-captured', (event) => {
    const payload = event?.payload || {};
    if (payload.kind === 'video-clip') isVideoMode = true;
    if (Number.isFinite(Number(payload.stepCount))) {
      stepCount = Number(payload.stepCount);
      render();
      if (!isVideoMode) flashCapture();
    }
  });

  listen?.('clickdemo://recording-status', (event) => {
    const snap = event?.payload || {};
    paused = Boolean(snap.paused);
    canRetry = Boolean(snap.canRetry);
    saveMessage = snap.message || '';
    if (snap.captureMode) isVideoMode = String(snap.captureMode).startsWith('video:');
    if (Number.isFinite(Number(snap.stepCount))) stepCount = Number(snap.stepCount);
    initialStepCount = Number(snap.initialStepCount) || 0;
    render();
  });
}

boot();
