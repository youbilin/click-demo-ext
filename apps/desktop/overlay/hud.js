const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const el = {
  capsule: document.getElementById('capsule'),
  dragGrip: document.getElementById('drag-grip'),
  stepBadge: document.getElementById('step-badge'),
  snapBtn: document.getElementById('snap-btn'),
  undoBtn: document.getElementById('undo-btn'),
  pauseBtn: document.getElementById('pause-btn'),
  stopBtn: document.getElementById('stop-btn'),
};

let paused = false;
let stepCount = 0;
let flashTimer = 0;

function render() {
  el.stepBadge.textContent = `${stepCount} 步`;
  el.capsule.classList.toggle('is-paused', paused);
  el.pauseBtn.textContent = paused ? '▶ 继续' : '⏸ 暂停';
  if (el.undoBtn) el.undoBtn.disabled = stepCount <= 0;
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
  if (stepCount <= 0) return;
  invoke?.('desktop_undo_last_step').catch(() => {});
});

el.pauseBtn.addEventListener('click', async () => {
  const cmd = paused ? 'desktop_resume_recording' : 'desktop_pause_recording';
  const res = await invoke?.(cmd).catch(() => null);
  if (res?.ok && res.snapshot) {
    paused = Boolean(res.snapshot.paused);
    stepCount = Number(res.snapshot.stepCount) || stepCount;
    render();
  }
});

el.stopBtn.addEventListener('click', () => {
  invoke?.('desktop_stop_recording').catch(() => {});
});

async function boot() {
  const statusRes = await invoke?.('desktop_get_recording_status').catch(() => null);
  if (statusRes?.ok && statusRes.snapshot) {
    paused = Boolean(statusRes.snapshot.paused);
    stepCount = Number(statusRes.snapshot.stepCount) || 0;
    render();
  }

  listen?.('clickdemo://step-captured', (event) => {
    const payload = event?.payload || {};
    if (Number.isFinite(Number(payload.stepCount))) {
      stepCount = Number(payload.stepCount);
      render();
      flashCapture();
    }
  });

  listen?.('clickdemo://recording-status', (event) => {
    const snap = event?.payload || {};
    paused = Boolean(snap.paused);
    if (Number.isFinite(Number(snap.stepCount))) stepCount = Number(snap.stepCount);
    render();
  });
}

boot();
