const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;
const emit = window.__TAURI__?.event?.emit;

const el = {
  backdrop: document.getElementById('backdrop'),
  highlight: document.getElementById('highlight'),
  highlightBadge: document.getElementById('highlight-badge'),
  highlightInterior: document.getElementById('highlight-interior'),
  regionActions: document.getElementById('region-actions'),
  regionSize: document.getElementById('region-size'),
  regionConfirm: document.getElementById('region-confirm'),
  regionConfirmLabel: document.getElementById('region-confirm-label'),
  regionReset: document.getElementById('region-reset'),
  displayLayer: document.getElementById('display-layer'),
  toolbar: document.getElementById('toolbar'),
  toolbarHint: document.getElementById('toolbar-hint'),
  sysaudioBtn: document.getElementById('sysaudio-btn'),
  teleprompterBtn: document.getElementById('teleprompter-btn'),
  cancelBtn: document.getElementById('cancel-btn'),
};

const COPY = {
  zh: {
    modeWindow: '锁定窗口',
    modeRegion: '框选区域',
    modeDisplay: '全屏',
    cancel: '取消 (Esc)',
    start: '开始录制',
    reset: '重选',
    hintWindow: '悬停选择窗口 · 单击锁定 · 拖拽可框选区域',
    hintRegion: '按住鼠标左键拖拽框选区域 · 拖边角可微调尺寸',
    hintDisplay: '点击任意显示器卡片立即开始全屏录制',
    displaySub: '点击开始全屏 / 跨应用录制',
    warnElevated: '管理员窗口',
    teleprompter: '隐身提词器',
    recSteps: '智能步进',
    recVideo: '流畅录像',
    sysAudioOn: '系统音: 开',
    sysAudioOff: '系统音: 关',
  },
  en: {
    modeWindow: 'Lock Window',
    modeRegion: 'Region',
    modeDisplay: 'Display',
    cancel: 'Cancel (Esc)',
    start: 'Start recording',
    reset: 'Reset',
    hintWindow: 'Hover window · Click to lock · Drag for region',
    hintRegion: 'Drag to select area · Drag handles to adjust',
    hintDisplay: 'Click any display card to start recording',
    displaySub: 'Click to record full display / multi-app',
    warnElevated: 'Administrator window',
    teleprompter: 'Teleprompter',
    recSteps: 'Smart Steps',
    recVideo: 'Smooth Video',
    sysAudioOn: 'Sys Audio: On',
    sysAudioOff: 'Sys Audio: Off',
  },
};

let lang = /^zh\b/i.test(navigator.language || '') ? 'zh' : 'en';
const T = (k) => COPY[lang]?.[k] || COPY.en[k];

const params = new URLSearchParams(location.search);
const initialMode = window.__CLICKVIDEO_INITIAL_MODE__ || params.get('mode');
const ownMonitor = window.__CLICKVIDEO_MONITOR__ || null;
let mode = ['window', 'region', 'display'].includes(initialMode) ? initialMode : 'window';
let targets = {
  virtualScreen: ownMonitor
    ? { x: ownMonitor.x, y: ownMonitor.y, width: ownMonitor.width, height: ownMonitor.height }
    : { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
  monitors: ownMonitor ? [ownMonitor] : [],
  windows: [],
};
let hoveredWindow = null;
let dragState = null;
let adjustState = null;
let selectedRegion = null;
let submitting = false;
let teleprompterOpen = false;
let recordingMode = 'steps';
let captureSystemAudio = true;

function applyLocale() {
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  el.toolbar.querySelector('[data-mode="window"]').textContent = T('modeWindow');
  el.toolbar.querySelector('[data-mode="region"]').textContent = T('modeRegion');
  el.toolbar.querySelector('[data-mode="display"]').textContent = T('modeDisplay');
  const recStepsBtn = el.toolbar.querySelector('[data-rec-mode="steps"]');
  const recVideoBtn = el.toolbar.querySelector('[data-rec-mode="video"]');
  if (recStepsBtn) recStepsBtn.textContent = T('recSteps');
  if (recVideoBtn) recVideoBtn.textContent = T('recVideo');
  if (el.teleprompterBtn) el.teleprompterBtn.textContent = T('teleprompter');
  el.cancelBtn.textContent = T('cancel');
  if (el.regionConfirmLabel) el.regionConfirmLabel.textContent = T('start');
  el.regionReset.textContent = T('reset');
}

function activeBounds() {
  if (ownMonitor && ownMonitor.width > 0 && ownMonitor.height > 0) {
    return ownMonitor;
  }
  return targets.virtualScreen;
}

function scaleMetrics() {
  const b = activeBounds();
  const cssW = Math.max(1, window.innerWidth);
  const cssH = Math.max(1, window.innerHeight);
  return {
    originX: b.x,
    originY: b.y,
    scaleX: b.width / cssW,
    scaleY: b.height / cssH,
  };
}

function cssToPhys(cx, cy) {
  const m = scaleMetrics();
  return {
    x: Math.round(m.originX + cx * m.scaleX),
    y: Math.round(m.originY + cy * m.scaleY),
  };
}

function physRectToCss(rect) {
  const m = scaleMetrics();
  return {
    left: (rect.x - m.originX) / m.scaleX,
    top: (rect.y - m.originY) / m.scaleY,
    width: rect.width / m.scaleX,
    height: rect.height / m.scaleY,
  };
}

function positionToolbarOnPrimaryMonitor() {
  if (ownMonitor) {
    el.toolbar.hidden = !ownMonitor.isPrimary;
    el.toolbar.style.left = `${Math.round(window.innerWidth / 2)}px`;
    el.toolbar.style.top = '22px';
    return;
  }
  const primary = targets.monitors.find((m) => m.isPrimary) || targets.monitors[0];
  if (!primary) return;
  const css = physRectToCss(primary);
  el.toolbar.style.left = `${Math.round(css.left + css.width / 2)}px`;
  el.toolbar.style.top = `${Math.round(css.top + 22)}px`;
}

function setHighlight(physRect, badgeHtml = '', adjustable = false) {
  if (!physRect || physRect.width <= 0 || physRect.height <= 0) {
    el.highlight.hidden = true;
    el.highlight.classList.remove('is-adjustable');
    el.backdrop.classList.remove('has-cutout');
    return;
  }
  const css = physRectToCss(physRect);
  el.highlight.style.left = `${Math.round(css.left)}px`;
  el.highlight.style.top = `${Math.round(css.top)}px`;
  el.highlight.style.width = `${Math.max(4, Math.round(css.width))}px`;
  el.highlight.style.height = `${Math.max(4, Math.round(css.height))}px`;
  el.highlight.hidden = false;
  el.highlight.classList.toggle('is-adjustable', adjustable);
  el.backdrop.classList.add('has-cutout');
  el.highlightBadge.innerHTML = badgeHtml;
  el.highlightBadge.hidden = !badgeHtml;
  el.highlightBadge.classList.toggle('is-inside', css.top < 46);
}

function renderDisplayCards() {
  el.displayLayer.innerHTML = '';
  const mons = ownMonitor ? [ownMonitor] : targets.monitors;
  for (const mon of mons) {
    const css = physRectToCss(mon);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'display-card';
    btn.style.left = `${Math.round(css.left + css.width / 2)}px`;
    btn.style.top = `${Math.round(css.top + css.height / 2)}px`;
    btn.innerHTML = `<strong>${escapeHtml(mon.name)}</strong><span>${escapeHtml(T('displaySub'))}</span>`;
    btn.addEventListener('mouseenter', () => {
      setHighlight({ x: mon.x, y: mon.y, width: mon.width, height: mon.height }, escapeHtml(mon.name), false);
    });
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      confirmTarget({
        mode: 'display',
        id: mon.id,
        name: mon.name,
        rect: { x: mon.x, y: mon.y, width: mon.width, height: mon.height },
      });
    });
    el.displayLayer.appendChild(btn);
  }
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function setMode(nextMode) {
  mode = nextMode;
  selectedRegion = null;
  dragState = null;
  adjustState = null;
  hoveredWindow = null;
  el.regionActions.hidden = true;
  document.body.className = `mode-${mode}`;

  for (const btn of el.toolbar.querySelectorAll('.mode-btn')) {
    btn.classList.toggle('is-active', btn.dataset.mode === mode);
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  }

  if (mode === 'window') {
    el.toolbarHint.textContent = T('hintWindow');
    el.displayLayer.hidden = true;
    setHighlight(null);
  } else if (mode === 'region') {
    el.toolbarHint.textContent = T('hintRegion');
    el.displayLayer.hidden = true;
    setHighlight(null);
  } else {
    el.toolbarHint.textContent = T('hintDisplay');
    el.displayLayer.hidden = false;
    renderDisplayCards();
    const primary = targets.monitors[0];
    if (primary) {
      setHighlight({ x: primary.x, y: primary.y, width: primary.width, height: primary.height }, escapeHtml(primary.name), false);
    }
  }
}

function hitTestWindow(physX, physY) {
  for (const win of targets.windows) {
    if (physX >= win.x && physY >= win.y && physX < win.x + win.width && physY < win.y + win.height) {
      return win;
    }
  }
  return null;
}

function isUiElement(target) {
  return Boolean(target?.closest?.('#toolbar, #region-actions, .display-card, #highlight'));
}

function showRegionActions(physRect) {
  const css = physRectToCss(physRect);
  el.regionSize.textContent = `${physRect.width} × ${physRect.height}`;
  el.regionActions.hidden = false;
  const barW = 240;
  const left = Math.min(Math.max(12, css.left + css.width - barW), window.innerWidth - barW - 12);
  const below = css.top + css.height + 10;
  const top = below + 46 < window.innerHeight ? below : Math.max(76, css.top - 48);
  el.regionActions.style.left = `${Math.round(left)}px`;
  el.regionActions.style.top = `${Math.round(top)}px`;
}

async function cancelSelector() {
  if (submitting) return;
  submitting = true;
  try {
    await invoke?.('desktop_cancel_selector');
  } catch {
    /* window may already be closing */
  }
}

async function confirmTarget(target) {
  if (submitting) return;
  submitting = true;
  try {
    await invoke?.('desktop_confirm_capture_target', { target, recordingMode, captureSystemAudio });
  } catch {
    submitting = false;
  }
}

function updateSysAudioUi() {
  if (!el.sysaudioBtn) return;
  el.sysaudioBtn.hidden = recordingMode !== 'video';
  el.sysaudioBtn.setAttribute('aria-pressed', String(captureSystemAudio));
  el.sysaudioBtn.classList.toggle('primary', captureSystemAudio);
  el.sysaudioBtn.textContent = captureSystemAudio ? T('sysAudioOn') : T('sysAudioOff');
}

function setRecordingMode(next) {
  recordingMode = next === 'video' ? 'video' : 'steps';
  for (const btn of el.toolbar.querySelectorAll('.rec-mode-btn')) {
    const active = btn.dataset.recMode === recordingMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  updateSysAudioUi();
}

el.toolbar.addEventListener('click', (event) => {
  const btn = event.target.closest('.mode-btn');
  if (btn?.dataset.mode) {
    setMode(btn.dataset.mode);
    emit?.('clickdemo://selector-mode', { mode: btn.dataset.mode }).catch?.(() => {});
    return;
  }
  const recBtn = event.target.closest('.rec-mode-btn');
  if (recBtn?.dataset.recMode) {
    setRecordingMode(recBtn.dataset.recMode);
    emit?.('clickdemo://selector-rec-mode', { recordingMode }).catch?.(() => {});
  }
});
el.sysaudioBtn?.addEventListener('click', () => {
  captureSystemAudio = !captureSystemAudio;
  updateSysAudioUi();
  emit?.('clickdemo://selector-sysaudio', { captureSystemAudio }).catch?.(() => {});
});
el.teleprompterBtn?.addEventListener('click', async () => {
  teleprompterOpen = !teleprompterOpen;
  el.teleprompterBtn.setAttribute('aria-pressed', String(teleprompterOpen));
  el.teleprompterBtn.classList.toggle('primary', teleprompterOpen);
  try {
    await invoke?.(teleprompterOpen ? 'desktop_teleprompter_show' : 'desktop_teleprompter_hide');
  } catch {
    teleprompterOpen = false;
    el.teleprompterBtn.setAttribute('aria-pressed', 'false');
    el.teleprompterBtn.classList.remove('primary');
  }
});
el.cancelBtn.addEventListener('click', () => cancelSelector());
el.regionReset.addEventListener('click', () => {
  selectedRegion = null;
  el.regionActions.hidden = true;
  setHighlight(null);
});
el.regionConfirm.addEventListener('click', () => {
  if (!selectedRegion) return;
  confirmTarget({ mode: 'region', rect: selectedRegion });
});

el.highlight.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || !selectedRegion) return;
  const handle = event.target.closest('[data-resize]')?.dataset.resize || null;
  const interior = Boolean(event.target.closest('#highlight-interior'));
  if (!handle && !interior) return;
  event.preventDefault();
  event.stopPropagation();
  const pt = cssToPhys(event.clientX, event.clientY);
  adjustState = {
    handle,
    startPhysX: pt.x,
    startPhysY: pt.y,
    orig: { ...selectedRegion },
  };
});

window.addEventListener('mousemove', (event) => {
  if (adjustState && selectedRegion) {
    const pt = cssToPhys(event.clientX, event.clientY);
    const dx = pt.x - adjustState.startPhysX;
    const dy = pt.y - adjustState.startPhysY;
    const b = activeBounds();
    const o = adjustState.orig;
    const minSize = 40;
    let x = o.x;
    let y = o.y;
    let width = o.width;
    let height = o.height;

    if (!adjustState.handle) {
      x = Math.max(b.x, Math.min(b.x + b.width - o.width, o.x + dx));
      y = Math.max(b.y, Math.min(b.y + b.height - o.height, o.y + dy));
    } else {
      const h = adjustState.handle;
      let left = o.x;
      let top = o.y;
      let right = o.x + o.width;
      let bottom = o.y + o.height;
      if (h.includes('w')) left = Math.max(b.x, Math.min(right - minSize, o.x + dx));
      if (h.includes('e')) right = Math.min(b.x + b.width, Math.max(left + minSize, o.x + o.width + dx));
      if (h.includes('n')) top = Math.max(b.y, Math.min(bottom - minSize, o.y + dy));
      if (h.includes('s')) bottom = Math.min(b.y + b.height, Math.max(top + minSize, o.y + o.height + dy));
      x = left;
      y = top;
      width = right - left;
      height = bottom - top;
    }

    selectedRegion = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
    setHighlight(selectedRegion, `${selectedRegion.width} × ${selectedRegion.height}`, true);
    showRegionActions(selectedRegion);
    return;
  }

  if (isUiElement(event.target) && !dragState) return;
  const pt = cssToPhys(event.clientX, event.clientY);

  if (dragState) {
    const dx = Math.abs(event.clientX - dragState.startCssX);
    const dy = Math.abs(event.clientY - dragState.startCssY);
    if (dx >= 8 || dy >= 8) {
      dragState.dragging = true;
      if (mode === 'window') {
        mode = 'region';
        document.body.className = 'mode-region';
        el.toolbarHint.textContent = T('hintRegion');
        for (const btn of el.toolbar.querySelectorAll('.mode-btn')) {
          btn.classList.toggle('is-active', btn.dataset.mode === 'region');
        }
      }
    }
    if (dragState.dragging) {
      const left = Math.min(dragState.startPhysX, pt.x);
      const top = Math.min(dragState.startPhysY, pt.y);
      const width = Math.abs(pt.x - dragState.startPhysX);
      const height = Math.abs(pt.y - dragState.startPhysY);
      const rect = { x: left, y: top, width, height };
      dragState.currentRect = rect;
      setHighlight(rect, `${width} × ${height}`, false);
    }
    return;
  }

  if (mode === 'window') {
    const win = hitTestWindow(pt.x, pt.y);
    hoveredWindow = win;
    if (!win) {
      setHighlight(null);
      return;
    }
    const app = win.appName ? `${escapeHtml(win.appName)} · ` : '';
    const warn = win.elevated ? `<span class="warn">${T('warnElevated')}</span>` : '';
    setHighlight(
      { x: win.x, y: win.y, width: win.width, height: win.height },
      `${app}${escapeHtml(win.title)} (${win.width}×${win.height})${warn}`,
      false,
    );
  }
});

window.addEventListener('mousedown', (event) => {
  if (event.button !== 0 || isUiElement(event.target) || mode === 'display') return;
  const pt = cssToPhys(event.clientX, event.clientY);
  selectedRegion = null;
  el.regionActions.hidden = true;
  dragState = {
    startCssX: event.clientX,
    startCssY: event.clientY,
    startPhysX: pt.x,
    startPhysY: pt.y,
    dragging: false,
    currentRect: null,
  };
});

window.addEventListener('mouseup', (event) => {
  if (event.button !== 0) return;
  if (adjustState) {
    adjustState = null;
    return;
  }
  if (!dragState) return;
  const finished = dragState;
  dragState = null;

  if (finished.dragging && finished.currentRect) {
    if (finished.currentRect.width >= 40 && finished.currentRect.height >= 40) {
      selectedRegion = finished.currentRect;
      setHighlight(selectedRegion, `${selectedRegion.width} × ${selectedRegion.height}`, true);
      showRegionActions(selectedRegion);
    } else {
      setHighlight(null);
    }
    return;
  }

  if (mode === 'window') {
    const pt = cssToPhys(event.clientX, event.clientY);
    const win = hitTestWindow(pt.x, pt.y) || hoveredWindow;
    if (win) {
      confirmTarget({
        mode: 'window',
        hwnd: win.hwnd,
        pid: win.pid,
        title: win.title,
        appName: win.appName,
        rect: { x: win.x, y: win.y, width: win.width, height: win.height },
      });
    }
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelSelector();
  } else if (event.key === 'Enter' && selectedRegion) {
    event.preventDefault();
    confirmTarget({ mode: 'region', rect: selectedRegion });
  }
});

async function boot() {
  try {
    const [settingsRes, targetsRes] = await Promise.all([
      invoke?.('workspace_get_settings').catch(() => null),
      invoke?.('desktop_list_capture_targets').catch(() => null),
    ]);
    if (settingsRes?.ok && (settingsRes.settings?.lang === 'en' || settingsRes.settings?.lang === 'zh')) {
      lang = settingsRes.settings.lang;
    }
    document.documentElement.dataset.theme = settingsRes?.settings?.theme || 'system';
    if (targetsRes?.ok && targetsRes.targets) {
      targets = targetsRes.targets;
    }
  } catch {
    /* fallback to defaults */
  }
  applyLocale();
  positionToolbarOnPrimaryMonitor();
  setMode(mode);
  listen?.('clickdemo://selector-mode', (event) => {
    const next = event?.payload?.mode;
    if (['window', 'region', 'display'].includes(next) && next !== mode) {
      setMode(next);
    }
  });
  listen?.('clickdemo://selector-rec-mode', (event) => {
    const next = event?.payload?.recordingMode;
    if (['steps', 'video'].includes(next) && next !== recordingMode) {
      setRecordingMode(next);
    }
  });
  listen?.('clickdemo://selector-sysaudio', (event) => {
    if (typeof event?.payload?.captureSystemAudio === 'boolean') {
      captureSystemAudio = event.payload.captureSystemAudio;
      updateSysAudioUi();
    }
  });
  updateSysAudioUi();
}

boot();
