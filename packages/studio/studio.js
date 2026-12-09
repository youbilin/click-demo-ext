/**
 * ClickDemo Studio — the local workbench.
 *
 * Everything in this file runs inside the extension's own page: no network, no
 * analytics, no remote fonts. It reads sessions from IndexedDB through the
 * service worker, renders the timeline on a canvas with the exact same camera
 * math the exported player uses, and produces the export artifacts.
 */

import {
  addRegion,
  clamp,
  countRegions,
  createSession,
  duplicateStep,
  guessTitle,
  moveStep,
  moveStepTo,
  removeRegion,
  removeStep,
  updateRegion,
  updateStep,
} from '../core/model.js';
import {
  buildTimeline,
  computeCamera,
  cursorGesturesForStep,
  DEFAULT_MOTION,
  EASINGS,
  projectPoint,
  sampleTimelineState,
  suggestScaleForStep,
} from '../core/motion-engine.js';
import { applyI18n, detectLang, pluralS, t } from '../core/i18n.js';
import { applyRedactions, redactText, redactionCoverage } from '../core/pii-redactor.js';
import {
  applyDirectorPatch,
  buildAiDirectorPrompt,
  CURSOR_PRESETS,
  hexToRgba,
  MOTION_PRESETS,
  normalizeDirector,
  resolveBackdrop,
  resolveCursorStyle,
} from '../core/director.js';
import { exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../core/html-exporter.js';
import {
  buildMarkdownBlogPackage,
  buildRichBlogHtml,
  drawKeystrokeBadge,
  drawStepAnnotations,
  renderAnnotatedFrameCanvas,
  renderLongGuideCanvas,
} from '../core/blog-exporter.js';
import { renderMp4, drawTimelineFrame, MP4_PRESETS } from '../core/mp4-muxer.js';
import { GifEncoder, GIF_PRESETS } from '../core/gif-encoder.js';
import { sanitizeImportedSession } from '../core/storage.js';
import { getPlatformAdapter } from './adapter.js';
import { createAnnotationController, isAnnotationTool } from './annotations.js';
import { createBlogViewController } from './blog-view.js';

/* ------------------------------- element map ------------------------------ */

const $ = (id) => document.getElementById(id);

const el = {
  welcome: $('welcome'),
  loadSample: $('load-sample-btn'),
  sessionList: $('session-list'),
  emptyState: $('empty-state'),
  editor: $('editor'),
  title: $('demo-title'),
  meta: $('demo-meta'),
  saveStatus: $('save-status'),
  storagePill: $('storage-pill'),
  langBtn: $('lang-btn'),
  refresh: $('refresh-btn'),
  newDemo: $('new-demo-btn'),
  recordModeSelect: $('record-mode-select'),
  importBtn: $('import-btn'),
  importInput: $('import-input'),
  undoBtn: $('undo-btn'),
  redoBtn: $('redo-btn'),
  aiDirectorBtn: $('ai-director-btn'),
  deleteBtn: $('delete-btn'),
  exportHtml: $('export-html-btn'),
  exportMore: $('export-more-btn'),
  exportMenu: $('export-menu'),
  exportMotion: $('export-motion'),
  exportPreset: $('export-preset'),
  exportStageStyle: $('export-stage-style'),
  exportTheme: $('export-theme'),
  exportAutoplay: $('export-autoplay'),
  exportLabels: $('export-labels'),
  exportVerify: $('export-verify'),
  exportHideFooter: $('export-hide-footer'),
  stageShell: $('stage-shell'),
  stageChrome: $('stage-chrome'),
  stageWinTitle: $('stage-win-title'),
  stage: $('stage'),
  canvas: $('stage-canvas'),
  stageEmpty: $('stage-empty'),
  targetGlow: $('target-glow'),
  ripple: $('stage-ripple'),
  rippleOuter: $('stage-ripple-outer'),
  callout: $('stage-callout'),
  calloutBadge: $('stage-callout-badge'),
  calloutTitle: $('stage-callout-title'),
  calloutBody: $('stage-callout-body'),
  cursor: $('stage-cursor'),
  regionLayer: $('region-layer'),
  drawPreview: $('draw-preview'),
  drawHint: $('draw-hint'),
  caption: $('caption'),
  captionBadge: document.querySelector('.caption-badge'),
  captionText: $('caption-text'),
  play: $('play-btn'),
  prev: $('prev-btn'),
  next: $('next-btn'),
  counter: $('step-counter'),
  scrub: $('scrub'),
  scrubFill: $('scrub-fill'),
  duration: $('duration'),
  timeline: $('timeline'),
  addBlur: $('add-blur-btn'),
  zoomIn: $('zoom-in-btn'),
  zoomOut: $('zoom-out-btn'),
  stepLabel: $('step-label'),
  stepNote: $('step-note'),
  stepZoomEnabled: $('step-zoom-enabled'),
  stepScale: $('step-scale'),
  stepScaleVal: $('step-scale-val'),
  stepTransitionPill: $('step-transition-pill'),
  autoZoom: $('auto-zoom-btn'),
  stepDuration: $('step-duration'),
  stepHold: $('step-hold'),
  regen: $('regen-btn'),
  frameUploadInput: $('frame-upload-input'),
  duplicateStep: $('duplicate-step-btn'),
  resetRedaction: $('reset-redaction-btn'),
  regionCount: $('region-count'),
  regionList: $('region-list'),
  toast: $('toast'),
  progress: $('progress'),
  progressLabel: $('progress-label'),
  progressFill: $('progress-fill'),
  progressCancel: $('progress-cancel'),
  aiModal: $('ai-modal'),
  aiCloseX: $('ai-close-x'),
  aiCloseBtn: $('ai-close-btn'),
  aiGoal: $('ai-goal'),
  aiCopyBtn: $('ai-copy-btn'),
  aiJsonInput: $('ai-json-input'),
  aiApplyBtn: $('ai-apply-btn'),
  wallpaperSwatches: $('wallpaper-swatches'),
  dirWindowChrome: $('dir-window-chrome'),
  dirSpotlight: $('dir-spotlight'),
  dirCalloutStyle: $('dir-callout-style'),
  dirCalloutPlacement: $('dir-callout-placement'),
  dirCalloutTheme: $('dir-callout-theme'),
  dirIntroTitle: $('dir-intro-title'),
  dirOutroTitle: $('dir-outro-title'),
  cursorPresets: $('cursor-presets'),
  dirCurSize: $('dir-cur-size'),
  dirCurSizeVal: $('dir-cur-size-val'),
  dirCurFill: $('dir-cur-fill'),
  dirCurStroke: $('dir-cur-stroke'),
  dirCurClick: $('dir-cur-click'),
  dirCurRipple: $('dir-cur-ripple'),
  dirMotionPreset: $('dir-motion-preset'),
  dirSpeed: $('dir-speed'),
  dirSpeedVal: $('dir-speed-val'),
  dirCapPos: $('dir-cap-pos'),
  dirCapCustomRow: $('dir-cap-custom-row'),
  dirCapX: $('dir-cap-x'),
  dirCapY: $('dir-cap-y'),
  dirCapFs: $('dir-cap-fs'),
  dirCapFsVal: $('dir-cap-fs-val'),
  dirCapFw: $('dir-cap-fw'),
  dirCapFg: $('dir-cap-fg'),
  dirCapBg: $('dir-cap-bg'),
  dirCapOpacity: $('dir-cap-opacity'),
  mcpSnippet: $('mcp-snippet'),
  mcpCopyBtn: $('mcp-copy-btn'),
  desktopSettingsBtn: $('desktop-settings-btn'),
  desktopModal: $('desktop-settings-modal'),
  dsXBtn: $('ds-x-btn'),
  dsCloseBtn: $('ds-close-btn'),
  dsSaveBtn: $('ds-save-btn'),
  dsQuitBtn: $('ds-quit-btn'),
  dsWorkspaceDir: $('ds-workspace-dir'),
  dsPickDirBtn: $('ds-pick-dir-btn'),
  dsOpenDirBtn: $('ds-open-dir-btn'),
  dsCloseTray: $('ds-close-tray'),
  dsAutostart: $('ds-autostart'),
  dsShortcut: $('ds-shortcut'),
  dsShortcutWarning: $('ds-shortcut-warning'),
  welcomeNote: document.querySelector('#welcome [data-i18n="welcomeNote"]'),
  welcomeExtension: $('welcome-extension'),
  welcomeDesktop: $('welcome-desktop'),
  themeBtn: $('theme-btn'),
  viewSwitcher: $('view-switcher'),
  stageWrap: document.querySelector('.stage-wrap'),
  panels: document.querySelector('.panels'),
  blogView: $('blog-view'),
  annPreviewSvg: $('ann-preview-svg'),
  annColors: $('ann-colors'),
  annList: $('ann-list'),
  annCount: $('ann-count'),
  clearAnnBtn: $('clear-ann-btn'),
};

/* --------------------------------- state ---------------------------------- */

const MAX_HISTORY = 40;

const state = {
  sessions: [],
  session: null,
  frames: {},
  images: new Map(), // stepId -> HTMLImageElement
  redactedCache: new Map(), // stepId -> {key, canvas}
  index: 0,
  lang: detectLang(),
  theme: 'system', // 'system' | 'light' | 'dark'
  recordMode: 'window', // 'window' | 'region' | 'display'
  blogCropMode: 'full', // 'full' | 'focus' | 'loupe'
  viewMode: 'demo', // 'demo' | 'blog'
  lastUsage: null,
  playing: false,
  playTimer: 0,
  animHandle: 0,
  tool: 'select', // 'select' | 'hotspot' | 'redact'
  drawing: null, // {startX, startY, x, y, camera}
  drawMode: 'pixelate', // 'pixelate' | 'blur' | 'solid'
  cancelExport: false,
  dirty: false,
  undoStack: [],
  redoStack: [],
  dragStepIndex: -1,
};

/* -------------------------------- messaging -------------------------------- */

const api = {
  async send(type, extra = {}) {
    return getPlatformAdapter().send(type, extra);
  },
};

/* --------------------------------- helpers -------------------------------- */

function tr(key, vars) {
  return t(state.lang, key, vars);
}

function transitionLabel(kind) {
  if (kind === 'focus') return tr('trFocus');
  if (kind === 'result') return tr('trResult');
  return tr('trOverview');
}

function renderStoragePill() {
  if (!el.storagePill || !state.lastUsage?.ok) return;
  const demoCount = state.lastUsage.usage.sessions;
  const mb = (state.lastUsage.usage.bytes / (1024 * 1024)).toFixed(1);
  el.storagePill.textContent = `${tr('demosCount', { n: demoCount, s: pluralS(demoCount) })} · ${mb} MB`;
}

function resolveEffectiveTheme(mode = state.theme) {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

function applyStudioTheme(mode = state.theme) {
  const valid = mode === 'light' || mode === 'dark' ? mode : 'system';
  state.theme = valid;
  const resolved = resolveEffectiveTheme(valid);
  document.documentElement.dataset.theme = resolved;
  if (el.themeBtn) {
    const key = valid === 'light' ? 'themeModeLight' : valid === 'dark' ? 'themeModeDark' : 'themeModeSystem';
    el.themeBtn.textContent = tr(key);
  }
}

el.themeBtn?.addEventListener('click', async () => {
  const order = ['system', 'light', 'dark'];
  const next = order[(order.indexOf(state.theme) + 1) % order.length];
  applyStudioTheme(next);
  await api.send('SET_SETTINGS', { patch: { theme: next } });
});

if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
    if (state.theme === 'system') applyStudioTheme('system');
  });
}

function setViewMode(mode) {
  const next = mode === 'blog' ? 'blog' : 'demo';
  state.viewMode = next;
  if (next === 'blog' && state.playing) stopPlayback();
  el.viewSwitcher?.querySelectorAll('[data-view-mode]').forEach((btn) => {
    const active = btn.dataset.viewMode === next;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (el.stageWrap) el.stageWrap.hidden = next === 'blog';
  if (el.panels) el.panels.hidden = next === 'blog';
  if (el.blogView) el.blogView.hidden = next !== 'blog';
  if (next === 'blog' && state.session) {
    blogViewCtrl.render().catch(() => {});
  } else if (next === 'demo' && state.session) {
    renderStage().catch(() => {});
  }
}

el.viewSwitcher?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-view-mode]');
  if (!btn) return;
  setViewMode(btn.dataset.viewMode || 'demo');
});

function applyStudioLang(lang) {
  state.lang = detectLang(lang);
  applyI18n(document, state.lang);
  document.title = tr('studioTitle');
  applyStudioTheme(state.theme);
  renderStoragePill();
  renderSessionList();
  if (state.session) {
    renderEditor();
    renderTimeline();
    renderInspector();
    if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  }
  setTool(state.tool, state.drawMode);
  updateTransport();
}

el.langBtn?.addEventListener('click', async () => {
  const next = state.lang === 'zh' ? 'en' : 'zh';
  applyStudioLang(next);
  await api.send('SET_SETTINGS', { patch: { lang: next } });
});

function toast(message, kind = 'ok', ms = 3200) {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.dataset.kind = kind;
  el.toast.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.toast.hidden = true;
  }, ms);
}

function showProgress(label) {
  el.progressLabel.textContent = label;
  el.progressFill.style.width = '0%';
  el.progress.hidden = false;
}

function setProgress(value, label) {
  el.progressFill.style.width = `${Math.round(clamp(value, 0, 1) * 100)}%`;
  if (label) el.progressLabel.textContent = label;
}

function hideProgress() {
  el.progress.hidden = true;
}

async function download(filename, blobOrText, mime = 'text/plain') {
  return getPlatformAdapter().saveFile(filename, blobOrText, mime);
}

function slugify(text, fallback = 'clickdemo-demo') {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || fallback;
}

function formatDate(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return '';
  }
}

function formatDuration(ms) {
  const total = Math.round((ms || 0) / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (typeof url === 'string' && !/^data:/i.test(url)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = url;
  });
}

async function imageForStep(step) {
  if (!step) return null;
  if (state.images.has(step.id)) return state.images.get(step.id);
  const url = state.frames[step.id];
  if (!url) return null;
  try {
    const img = await loadImage(url);
    state.images.set(step.id, img);
    return img;
  } catch {
    return null;
  }
}

function frameSize(step) {
  const img = state.images.get(step?.id);
  if (img) return { width: img.naturalWidth, height: img.naturalHeight };
  const vp = step?.viewport || state.session?.viewport || { width: 1280, height: 800 };
  return { width: vp.width, height: vp.height };
}

function regionsKey(step) {
  return JSON.stringify((step?.regions || []).map((r) => [r.x, r.y, r.w, r.h, r.mode]));
}

/**
 * Returns a canvas with the frame's redaction regions destructively applied.
 * Cached per (step, regions) so scrubbing stays smooth.
 */
async function redactedCanvasFor(step) {
  const img = await imageForStep(step);
  const key = regionsKey(step);
  const cached = state.redactedCache.get(step.id);
  if (cached && cached.key === key) return cached.canvas;

  const { width, height } = frameSize(step);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);
  if (img) ctx.drawImage(img, 0, 0, width, height);

  if (step.regions?.length) {
    const image = ctx.getImageData(0, 0, width, height);
    const working = { data: new Uint8ClampedArray(image.data), width, height };
    applyRedactions(working, step.regions, {});
    ctx.putImageData(new ImageData(working.data, width, height), 0, 0);
  }

  state.redactedCache.set(step.id, { key, canvas });
  return canvas;
}

/* ------------------------------ session loading ---------------------------- */

async function loadSessionList() {
  const res = await api.send('LIST_SESSIONS');
  if (!res.ok) {
    toast(res.reason === 'worker_unreachable' ? 'Background worker is not reachable — reload the extension.' : 'Could not list demos.', 'error', 5000);
    return;
  }
  state.sessions = res.sessions || [];
  renderSessionList();

  const usage = await api.send('STORAGE_USAGE');
  state.lastUsage = usage;
  renderStoragePill();

  if (!state.session && state.sessions.length) {
    const params = new URLSearchParams(location.search);
    const wanted = params.get('session');
    const pick = (wanted && state.sessions.find((s) => s.id === wanted)) || state.sessions[0];
    await selectSession(pick.id);
  } else if (!state.sessions.length) {
    showEmpty();
  }
}

function showEmpty() {
  el.editor.hidden = true;
  el.welcome.hidden = false;
  el.emptyState.hidden = false;
}

function renderSessionList() {
  if (!el.sessionList) return;
  el.sessionList.innerHTML = '';
  el.emptyState.hidden = state.sessions.length > 0;

  for (const item of state.sessions) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'session-item';
    btn.setAttribute('aria-current', state.session?.id === item.id ? 'true' : 'false');

    const title = document.createElement('strong');
    title.textContent = item.title || 'Untitled Demo';
    const meta = document.createElement('span');
    const bits = [tr('stepsCount', { n: item.stepCount, s: pluralS(item.stepCount) })];
    if (item.regionCount) bits.push(tr('redactionsCount', { n: item.regionCount }));
    meta.textContent = bits.join(' · ');

    btn.append(title, meta);
    btn.addEventListener('click', () => selectSession(item.id));
    li.appendChild(btn);
    el.sessionList.appendChild(li);
  }
}

async function selectSession(id) {
  if (state.session && state.dirty) await persistSession();
  const res = await api.send('GET_SESSION', { id });
  if (!res.ok) {
    toast('That demo could not be loaded.', 'error');
    return;
  }
  const framesRes = await api.send('GET_SESSION_FRAMES', { id });
  state.session = res.session;
  state.frames = framesRes.ok ? framesRes.frames : {};
  state.images.clear();
  state.redactedCache.clear();
  state.undoStack = [];
  state.redoStack = [];
  state.index = 0;
  state.dirty = false;
  setTool('select');
  syncHistoryButtons();

  el.welcome.hidden = true;
  el.editor.hidden = false;
  if (el.exportMotion) el.exportMotion.value = state.session.motion || 'smooth';
  if (el.exportStageStyle) el.exportStageStyle.value = state.session.stageStyle || 'framed';
  syncStageShell();
  renderSessionList();
  renderEditor();
  await renderStage();
  renderTimeline();
  renderInspector();
  if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  playTimelineReset();
}

/* -------------------------------- history --------------------------------- */

function snapshotState() {
  if (!state.session) return null;
  return {
    session: JSON.parse(JSON.stringify(state.session)),
    frames: { ...state.frames },
    index: state.index,
  };
}

function pushUndo() {
  const snap = snapshotState();
  if (!snap) return;
  state.undoStack.push(snap);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
  syncHistoryButtons();
}

function syncHistoryButtons() {
  if (el.undoBtn) el.undoBtn.disabled = state.undoStack.length === 0;
  if (el.redoBtn) el.redoBtn.disabled = state.redoStack.length === 0;
}

async function applySnapshot(snap) {
  if (!snap) return;
  state.session = snap.session;
  state.frames = { ...snap.frames };
  state.index = clamp(snap.index, 0, Math.max(0, (snap.session.steps?.length || 1) - 1));
  state.redactedCache.clear();
  state.dirty = true;
  // Re-save any frame restored by undo if it was deleted from IndexedDB.
  for (const step of state.session.steps || []) {
    if (typeof state.frames[step.id] === 'string' && state.frames[step.id].startsWith('data:') && !step.frameId) {
      const saved = await api.send('SAVE_FRAME', {
        sessionId: state.session.id,
        stepId: step.id,
        dataUrl: state.frames[step.id],
        width: step.viewport?.width || 1280,
        height: step.viewport?.height || 800,
      });
      if (saved.ok) step.frameId = saved.frameId;
    }
  }
  await persistSession();
  renderEditor();
  await renderStage();
  renderTimeline();
  renderInspector();
  if (state.viewMode === 'blog') blogViewCtrl.render().catch(() => {});
  updateTransport();
  syncHistoryButtons();
}

async function undo() {
  if (!state.undoStack.length) return;
  const current = snapshotState();
  if (current) state.redoStack.push(current);
  const prev = state.undoStack.pop();
  await applySnapshot(prev);
  toast(tr('toastUndid'));
}

async function redo() {
  if (!state.redoStack.length) return;
  const current = snapshotState();
  if (current) state.undoStack.push(current);
  const next = state.redoStack.pop();
  await applySnapshot(next);
  toast(tr('toastRedid'));
}

el.undoBtn?.addEventListener('click', () => undo());
el.redoBtn?.addEventListener('click', () => redo());

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.session) renderStage().catch(() => {});
  }, 120);
});

let autosaveTimer = 0;

function setSavePill(mode) {
  if (!el.saveStatus) return;
  if (!mode) {
    el.saveStatus.hidden = true;
    return;
  }
  el.saveStatus.hidden = false;
  el.saveStatus.dataset.state = mode;
  el.saveStatus.textContent = mode === 'saving' ? tr('saveStatusSaving') : tr('saveStatusSaved');
}

function scheduleAutosave() {
  state.dirty = true;
  setSavePill('saving');
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    persistSession().catch(() => {});
  }, 420);
}

async function persistSession() {
  clearTimeout(autosaveTimer);
  if (!state.session) return;
  setSavePill('saving');
  const res = await api.send('SAVE_SESSION', { session: state.session });
  if (!res.ok) {
    setSavePill(null);
    toast('Could not save. Storage may be full.', 'error');
    return;
  }
  state.session = res.session;
  state.dirty = false;
  setSavePill('saved');
  const row = state.sessions.find((s) => s.id === res.session.id);
  if (row) {
    row.title = res.session.title;
    row.stepCount = res.session.steps.length;
    row.regionCount = countRegions(res.session);
    row.updatedAt = res.session.updatedAt;
    renderSessionList();
  }
}

/* --------------------------------- editor --------------------------------- */

function renderEditor() {
  if (!state.session) return;
  const s = state.session;
  el.title.value = s.title || '';
  const bits = [
    tr('stepsCount', { n: s.steps.length, s: pluralS(s.steps.length) }),
    formatDate(s.updatedAt),
  ];
  if (s.siteUrl) {
    try {
      bits.push(new URL(s.siteUrl).hostname);
    } catch {
      /* ignore */
    }
  }
  el.meta.textContent = bits.join(' · ');
}

el.title?.addEventListener('input', () => {
  if (!state.session) return;
  state.session.title = el.title.value.slice(0, 120);
  scheduleAutosave();
});

el.title?.addEventListener('blur', () => persistSession());

/* -------------------------------- stage draw ------------------------------- */

let stageCtx = null;

/** Keeps the stage inside the first screen so the timeline stays visible. */
const STAGE_MAX_HEIGHT_RATIO = 0.58;
const STAGE_MIN_HEIGHT = 200;

function activeDirector() {
  const stageStyle = state.session?.stageStyle || el.exportStageStyle?.value || 'framed';
  return normalizeDirector(state.session?.director, { stageStyle });
}

function syncStageShell() {
  if (!el.stageShell) return;
  const stageStyle = state.session?.stageStyle || el.exportStageStyle?.value || 'framed';
  const dir = activeDirector();
  const bd = resolveBackdrop(dir, stageStyle);
  const curStyle = resolveCursorStyle(dir);
  const cap = dir.caption;
  const co = dir.callout;
  const coBg = co.theme === 'light-frosted' ? 'rgba(255,255,255,0.95)' : co.theme === 'accent' ? hexToRgba(co.accentColor, 0.94) : 'rgba(11,17,32,0.92)';
  const coFg = co.theme === 'light-frosted' || co.theme === 'accent' ? '#0f172a' : '#f8fafc';
  const coBorder = co.theme === 'light-frosted' ? 'rgba(15,23,42,0.14)' : hexToRgba(co.accentColor, 0.52);

  el.stageShell.classList.toggle('is-framed', bd.framed);
  el.stageShell.style.setProperty('--stage-backdrop', bd.preset.css);
  el.stage.style.setProperty('--stage-spot-dim', String(dir.spotlight.dimOpacity));
  el.stage.style.setProperty('--cur-fill', curStyle.fillColor);
  el.stage.style.setProperty('--cur-stroke', curStyle.strokeColor);
  el.stage.style.setProperty('--cur-click', curStyle.clickColor);
  el.stage.style.setProperty('--cur-size', String(curStyle.size));
  el.stage.style.setProperty('--cap-fs', `${cap.fontSize}px`);
  el.stage.style.setProperty('--cap-fw', String(cap.fontWeight));
  el.stage.style.setProperty('--cap-fg', cap.textColor);
  el.stage.style.setProperty('--cap-bg', hexToRgba(cap.bgColor, cap.bgOpacity));
  el.stage.style.setProperty('--cap-radius', `${cap.radius}px`);
  el.stage.style.setProperty('--cap-maxw', `${cap.maxWidth}px`);
  el.stage.style.setProperty('--cap-x', `${cap.customX}%`);
  el.stage.style.setProperty('--cap-y', `${cap.customY}%`);
  el.stage.style.setProperty('--callout-bg', coBg);
  el.stage.style.setProperty('--callout-fg', coFg);
  el.stage.style.setProperty('--callout-border', coBorder);
  el.stage.style.setProperty('--callout-accent', co.accentColor);
  el.stage.style.setProperty('--callout-fs', `${co.fontSize}px`);
  el.stage.style.setProperty('--callout-maxw', `${co.maxWidth}px`);

  if (el.cursor) {
    el.cursor.setAttribute('data-shape', curStyle.shape);
    el.cursor.classList.toggle('is-glow', Boolean(curStyle.glow));
  }
  if (el.caption) {
    el.caption.setAttribute('data-pos', cap.position || 'bottom-center');
  }
  if (el.stageChrome) {
    el.stageChrome.hidden = !(bd.framed && bd.windowChrome);
    el.stageChrome.classList.toggle('is-light', Boolean(bd.preset.light));
  }
  if (el.stageWinTitle) {
    let winTitle = bd.windowTitle;
    if (!winTitle && state.session?.siteUrl) {
      try { winTitle = new URL(state.session.siteUrl).hostname; } catch { /* ignore */ }
    }
    el.stageWinTitle.textContent = redactText(winTitle || state.session?.title || '');
  }
}

function syncCanvasSize() {
  const step = currentStep();
  const frame = frameSize(step);
  const aspect = frame.height ? frame.width / frame.height : 1.6;
  const framed = (state.session?.stageStyle || el.exportStageStyle?.value || 'framed') !== 'bleed';
  const shellPad = framed ? 32 : 0;

  // A 1280x800 recording is 1.6:1; at full panel width that is taller than the
  // viewport and pushes the step list below the fold. Cap the height and derive the
  // width from the aspect ratio instead of letting `width: 100%` decide.
  const wrap = el.stageShell?.parentElement || el.stage.parentElement;
  const available = Math.max(320, (wrap?.clientWidth || 900) - shellPad);
  const maxHeight = Math.max(STAGE_MIN_HEIGHT, window.innerHeight * STAGE_MAX_HEIGHT_RATIO - shellPad);
  let width = available;
  let height = width / aspect;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * aspect;
  }

  el.stage.style.aspectRatio = String(aspect);
  el.stage.style.width = `${Math.round(width)}px`;
  el.stage.style.height = `${Math.round(height)}px`;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  if (el.canvas.width !== w || el.canvas.height !== h) {
    el.canvas.width = w;
    el.canvas.height = h;
  }
  stageCtx = el.canvas.getContext('2d');
  stageCtx.imageSmoothingQuality = 'high';
}

function currentStep() {
  return state.session?.steps?.[state.index] ?? null;
}

async function renderStage() {
  const step = currentStep();
  syncCanvasSize();
  updateTransport();

  if (!step) {
    el.stageEmpty.hidden = false;
    if (stageCtx) stageCtx.clearRect(0, 0, el.canvas.width, el.canvas.height);
    return;
  }

  const img = await imageForStep(step);
  el.stageEmpty.hidden = Boolean(img);
  await redactedCanvasFor(step);
  syncCanvasSize();

  const effectiveScale = step.zoomEnabled === false || step.kind === 'result' ? 1 : (step.scale ?? DEFAULT_MOTION.defaultScale);
  const camera = computeCamera(step.nx, step.ny, effectiveScale);
  drawStage(step, camera);

  placeMarkers(step, camera);
  placeTargetGlow(step, camera, step.kind === 'result' ? 0 : 0.72);
  renderRegionBoxes(step, camera);

  const dir = activeDirector();
  const calloutStyle = dir.callout.style || 'floating';
  const hasFloating = (calloutStyle === 'floating' || calloutStyle === 'both') && step.kind !== 'result' && Boolean(step.nRect);
  const wantBar = calloutStyle === 'bar' || calloutStyle === 'both' || (!hasFloating && calloutStyle !== 'none');
  if (el.caption) el.caption.hidden = !wantBar;
  el.captionBadge.textContent = String(state.index + 1);
  el.captionText.textContent = redactText(step.label || `Step ${state.index + 1}`);
}

function drawStage(step, camera, prevStep = null, fadeAlpha = 1) {
  if (!stageCtx) return;
  const { width, height } = el.canvas;
  stageCtx.save();
  stageCtx.clearRect(0, 0, width, height);
  stageCtx.fillStyle = '#0f172a';
  stageCtx.fillRect(0, 0, width, height);

  const canvas = state.redactedCache.get(step.id)?.canvas;
  const img = state.images.get(step.id);
  const prevCanvas = prevStep ? (state.redactedCache.get(prevStep.id)?.canvas || state.images.get(prevStep.id)) : null;

  stageCtx.translate(camera.tx * width, camera.ty * height);
  stageCtx.scale(camera.scale, camera.scale);
  if (prevCanvas && fadeAlpha < 1) {
    stageCtx.globalAlpha = 1;
    stageCtx.drawImage(prevCanvas, 0, 0, width, height);
  }
  stageCtx.globalAlpha = prevCanvas ? fadeAlpha : 1;
  if (canvas) stageCtx.drawImage(canvas, 0, 0, width, height);
  else if (img) stageCtx.drawImage(img, 0, 0, width, height);
  if (Array.isArray(step.annotations) && step.annotations.length) {
    drawStepAnnotations(stageCtx, step.annotations, width, height);
  }
  stageCtx.globalAlpha = 1;
  stageCtx.restore();

  if (step.keystroke) {
    drawKeystrokeBadge(stageCtx, step.keystroke, width, height, { corner: 'bottom-right' });
  }
}

function placeStageCallout(step, camera, visible) {
  if (!el.callout) return;
  const dir = activeDirector();
  const style = dir.callout.style || 'floating';
  const wantFloating = style === 'floating' || style === 'both';
  const cTitle = step && redactText(step.calloutTitle || step.label || '');
  const cBody = step && redactText(step.calloutBody || step.note || '');
  if (!wantFloating || !visible || !step || step.kind === 'result' || !step.nRect || (!cTitle && !cBody)) {
    el.callout.classList.remove('is-visible');
    return;
  }
  if (el.calloutBadge) el.calloutBadge.textContent = String(state.index + 1);
  if (el.calloutTitle) el.calloutTitle.textContent = cTitle;
  if (el.calloutBody) {
    el.calloutBody.textContent = cBody;
    el.calloutBody.hidden = !cBody;
  }
  const r = step.nRect;
  const rx = camera.tx + camera.scale * r.x;
  const ry = camera.ty + camera.scale * r.y;
  const rw = r.w * camera.scale;
  const rh = r.h * camera.scale;
  const cx = clamp(rx + rw / 2, 0.22, 0.78);
  const cy = clamp(ry + rh / 2, 0.16, 0.84);
  const belowY = ry + rh + 0.032;
  const aboveY = ry - 0.032;
  const placement = dir.callout.placement || 'auto';
  el.callout.classList.remove('is-side');
  el.callout.style.right = 'auto';
  if (placement === 'left') {
    el.callout.classList.add('is-side');
    el.callout.style.left = 'auto';
    el.callout.style.right = `${(clamp(1 - rx + 0.025, 0.06, 0.76) * 100).toFixed(2)}%`;
    el.callout.style.top = `${(cy * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
  } else if (placement === 'right') {
    el.callout.classList.add('is-side');
    el.callout.style.left = `${(clamp(rx + rw + 0.025, 0.06, 0.72) * 100).toFixed(2)}%`;
    el.callout.style.top = `${(cy * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
  } else if (placement === 'top' || (placement === 'auto' && !(belowY < 0.74 || aboveY < 0.2))) {
    el.callout.style.left = `${(cx * 100).toFixed(2)}%`;
    el.callout.style.top = 'auto';
    el.callout.style.bottom = `${(clamp(1 - aboveY, 0.08, 0.8) * 100).toFixed(2)}%`;
  } else {
    el.callout.style.left = `${(cx * 100).toFixed(2)}%`;
    el.callout.style.top = `${(clamp(belowY, 0.08, 0.78) * 100).toFixed(2)}%`;
    el.callout.style.bottom = 'auto';
  }
  el.callout.classList.add('is-visible');
}

function placeTargetGlow(step, camera, alpha = 0.72) {
  if (!el.targetGlow) return;
  if (!step || !step.nRect || step.kind === 'result' || alpha <= 0.01) {
    el.targetGlow.style.opacity = '0';
    el.targetGlow.classList.remove('is-spotlight');
    placeStageCallout(step, camera, false);
    return;
  }
  const dir = activeDirector();
  const useSpot = Boolean(dir.spotlight.enabled) && step.spotlight !== false && alpha > 0.08;
  el.targetGlow.classList.toggle('is-spotlight', useSpot);
  const r = step.nRect;
  el.targetGlow.style.left = `calc(${(camera.tx + camera.scale * r.x) * 100}% - 3px)`;
  el.targetGlow.style.top = `calc(${(camera.ty + camera.scale * r.y) * 100}% - 3px)`;
  el.targetGlow.style.width = `calc(${r.w * camera.scale * 100}% + 6px)`;
  el.targetGlow.style.height = `calc(${r.h * camera.scale * 100}% + 6px)`;
  el.targetGlow.style.opacity = String(alpha);
  placeStageCallout(step, camera, alpha > 0.25);
}

function fireStageRipples(targetStage) {
  const rippleMode = activeDirector().cursor.ripple || 'double';
  if (rippleMode === 'none') return;
  const nodes = rippleMode === 'pulse' ? [el.ripple] : [el.ripple, el.rippleOuter];
  for (const node of nodes) {
    if (!node) continue;
    node.style.left = `${targetStage.x * 100}%`;
    node.style.top = `${targetStage.y * 100}%`;
    node.classList.remove('is-firing');
    void node.offsetWidth;
    node.classList.add('is-firing');
  }
}

function placeMarkers(step, camera, opts = {}) {
  const isResult = step?.kind === 'result';
  el.cursor.style.display = isResult ? 'none' : '';
  if (isResult) return;

  const target = projectPoint({ x: step.nx, y: step.ny }, camera);
  const cur = opts.cursorStage || target;
  const gesture = opts.cursorGesture || cursorGesturesForStep(step.kind || 'click').hover;
  const cScale = opts.cursorScale ?? 1;
  const cTilt = opts.cursorTiltDeg ?? 0;

  el.cursor.setAttribute('data-gesture', gesture === 'none' ? 'arrow' : gesture);
  el.cursor.style.left = `${cur.x * 100}%`;
  el.cursor.style.top = `${cur.y * 100}%`;
  el.cursor.style.transform =
    cTilt || cScale !== 1
      ? `rotate(${cTilt.toFixed(2)}deg) scale(${cScale.toFixed(3)})`
      : '';
}

function positionRegionBoxes(step, camera) {
  const nodes = el.regionLayer.children;
  const regions = step.regions || [];
  if (nodes.length !== regions.length) {
    renderRegionBoxes(step, camera);
    return;
  }
  for (let i = 0; i < regions.length; i += 1) {
    const region = regions[i];
    const box = nodes[i];
    box.style.left = `${(camera.tx + camera.scale * region.x) * 100}%`;
    box.style.top = `${(camera.ty + camera.scale * region.y) * 100}%`;
    box.style.width = `${region.w * camera.scale * 100}%`;
    box.style.height = `${region.h * camera.scale * 100}%`;
  }
}

function renderRegionBoxes(step, camera) {
  el.regionLayer.innerHTML = '';
  const boxes = (step.regions || []).map((region, index) => {
    const box = document.createElement('div');
    box.className = 'region-box';
    box.dataset.index = String(index);
    box.dataset.mode = region.mode;
    box.dataset.label = region.baked ? `${region.mode} · baked` : region.mode;
    box.style.left = `${(camera.tx + camera.scale * region.x) * 100}%`;
    box.style.top = `${(camera.ty + camera.scale * region.y) * 100}%`;
    box.style.width = `${region.w * camera.scale * 100}%`;
    box.style.height = `${region.h * camera.scale * 100}%`;
    box.title = region.baked
      ? `Auto-detected ${region.mode} (already burned into captured pixels)`
      : `Manual ${region.mode} — click to remove`;
    box.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (region.baked) {
        toast('Auto-redacted pixels were already destroyed at capture time for privacy.', 'ok', 3600);
        return;
      }
      await dropRegion(index);
    });
    el.regionLayer.appendChild(box);
    return box;
  });
  return boxes;
}

/* -------------------------------- regions UI ------------------------------- */

async function dropRegion(index) {
  const step = currentStep();
  if (!step) return;
  const target = step.regions?.[index];
  if (target?.baked) {
    toast('Auto-redacted pixels were destroyed at capture time and cannot be un-blurred.', 'ok', 3800);
    return;
  }
  pushUndo();
  const { session } = removeRegion(state.session, step.id, index);
  state.session = session;
  state.dirty = true;
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

async function changeRegionMode(index, nextMode) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const { session } = updateRegion(state.session, step.id, index, { mode: nextMode });
  state.session = session;
  state.dirty = true;
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

async function addRegionToCurrent(region) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const { session } = addRegion(state.session, step.id, region);
  state.session = session;
  state.dirty = true;
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

function setTool(tool, mode = null) {
  state.tool = tool;
  if (mode) state.drawMode = mode;
  if (el.stage) el.stage.dataset.tool = tool;

  document.querySelectorAll('[data-tool]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tool === tool);
  });
  document.querySelectorAll('[data-add-region]').forEach((btn) => {
    btn.classList.toggle('is-active', tool === 'redact' && btn.dataset.addRegion === state.drawMode);
  });

  if (tool === 'redact') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintRedact', { mode: state.drawMode });
  } else if (tool === 'hotspot') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintHotspot');
  } else if (tool === 'ann-rect') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnRect');
  } else if (tool === 'ann-arrow') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnArrow');
  } else if (tool === 'ann-badge') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnBadge');
  } else if (tool === 'ann-highlight') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnHighlight');
  } else if (tool === 'ann-text') {
    el.drawHint.hidden = false;
    el.drawHint.textContent = tr('hintAnnText');
  } else {
    el.drawHint.hidden = true;
  }
}

function beginDraw(mode = state.drawMode) {
  if (!currentStep()) {
    toast('Record or select a step first.', 'error');
    return;
  }
  setTool('redact', mode);
}

document.querySelectorAll('[data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextTool = btn.dataset.tool || 'select';
    if (nextTool === 'redact') beginDraw(state.drawMode);
    else setTool(nextTool);
  });
});

document.querySelectorAll('[data-add-region]').forEach((btn) => {
  btn.addEventListener('click', () => {
    beginDraw(btn.dataset.addRegion || 'pixelate');
  });
});

el.addBlur?.addEventListener('click', () => beginDraw('blur'));
el.zoomIn?.addEventListener('click', () => nudgeZoom(0.12));
el.zoomOut?.addEventListener('click', () => nudgeZoom(-0.12));
el.autoZoom?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step) return;
  const ideal = suggestScaleForStep({ ...step, zoomEnabled: true }, step.viewport || state.session?.viewport);
  pushUndo();
  const { session } = updateStep(state.session, step.id, { scale: ideal, zoomEnabled: ideal > 1.04 });
  state.session = session;
  state.dirty = true;
  await persistSession();
  await performStageUpdate();
  renderInspector();
  renderTimeline();
  toast(ideal > 1.04 ? tr('toastAutoZoom', { scale: ideal.toFixed(2) }) : tr('toastAutoZoomOverview'));
});

async function nudgeZoom(delta) {
  const step = currentStep();
  if (!step) return;
  pushUndo();
  const next = clamp((step.scale ?? 1.55) + delta, 1, 2.6);
  const { session } = updateStep(state.session, step.id, { scale: next, zoomEnabled: next > 1.04 });
  state.session = session;
  state.dirty = true;
  await persistSession();
  await performStageUpdate();
  renderInspector();
}

function stagePointFromEvent(event) {
  const rect = el.stage.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
    y: clamp((event.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
  };
}

/**
 * Inverts the camera transform: a point in stage space -> a point in normalized
 * image space. Without this a blur box drawn while zoomed in would land on the
 * wrong part of the screenshot.
 */
function stageToImage(point, camera) {
  return {
    x: clamp((point.x - camera.tx) / camera.scale, 0, 1),
    y: clamp((point.y - camera.ty) / camera.scale, 0, 1),
  };
}

function activeCamera() {
  const step = currentStep();
  if (!step) return computeCamera(0.5, 0.5, 1);
  const s = step.zoomEnabled === false || step.kind === 'result' ? 1 : (step.scale ?? DEFAULT_MOTION.defaultScale);
  return computeCamera(step.nx, step.ny, s);
}

el.stage?.addEventListener('pointerdown', async (event) => {
  if (event.button !== 0) return;
  if (state.drawing) return;
  // Clicking an existing region box removes it — that path is handled by the box's
  // own listener, so a drag must not start from it.
  if (event.target.closest?.('.region-box')) return;

  if (state.tool === 'hotspot') {
    const step = currentStep();
    if (!step) return;
    const camera = activeCamera();
    const imgPt = stageToImage(stagePointFromEvent(event), camera);
    const vp = step.viewport || state.session?.viewport || { width: 1280, height: 800 };
    pushUndo();
    const { session } = updateStep(state.session, step.id, {
      nx: imgPt.x,
      ny: imgPt.y,
      x: imgPt.x * vp.width,
      y: imgPt.y * vp.height,
    });
    state.session = session;
    state.dirty = true;
    await persistSession();
    await renderStage();
    toast(tr('toastTargetMoved'));
    return;
  }

  if (state.tool !== 'redact') return;

  const point = stagePointFromEvent(event);
  state.drawing = { ...point, startX: point.x, startY: point.y, camera: activeCamera() };
  el.drawPreview.hidden = false;
  el.drawPreview.style.left = `${point.x * 100}%`;
  el.drawPreview.style.top = `${point.y * 100}%`;
  el.drawPreview.style.width = '0%';
  el.drawPreview.style.height = '0%';
  el.stage.setPointerCapture(event.pointerId);
});

el.stage?.addEventListener('pointermove', (event) => {
  if (!state.drawing) return;
  const point = stagePointFromEvent(event);
  state.drawing.x = point.x;
  state.drawing.y = point.y;
  const left = Math.min(state.drawing.startX, point.x);
  const top = Math.min(state.drawing.startY, point.y);
  el.drawPreview.style.left = `${left * 100}%`;
  el.drawPreview.style.top = `${top * 100}%`;
  el.drawPreview.style.width = `${Math.abs(point.x - state.drawing.startX) * 100}%`;
  el.drawPreview.style.height = `${Math.abs(point.y - state.drawing.startY) * 100}%`;
});

el.stage?.addEventListener('pointerup', async (event) => {
  if (!state.drawing) return;
  const draw = state.drawing;
  state.drawing = null;
  el.drawPreview.hidden = true;
  try {
    el.stage.releasePointerCapture(event.pointerId);
  } catch {
    /* pointer may already be released */
  }

  const camera = draw.camera || activeCamera();
  const a = stageToImage({ x: draw.startX, y: draw.startY }, camera);
  const b = stageToImage({ x: draw.x, y: draw.y }, camera);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  if (w < 0.004 || h < 0.004) return; // ignore accidental clicks

  await addRegionToCurrent({ x, y, w, h, mode: state.drawMode, source: 'manual', baked: false });
  toast(tr('toastRegionAdded', { mode: state.drawMode }));
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (state.drawing) {
      state.drawing = null;
      el.drawPreview.hidden = true;
    }
    annotationsCtrl.cancelDraft();
    if (state.tool !== 'select') setTool('select');
  }
});

/* -------------------------------- timeline UI ------------------------------ */

function renderTimeline() {
  if (!el.timeline || !state.session) return;
  const tl = buildTimeline(state.session);
  el.timeline.innerHTML = '';
  state.session.steps.forEach((step, index) => {
    const scene = tl.scenes[index];
    const li = document.createElement('li');
    li.className = 'step-item';
    li.draggable = true;
    li.dataset.index = String(index);
    li.setAttribute('aria-current', index === state.index ? 'true' : 'false');

    li.addEventListener('dragstart', (event) => {
      state.dragStepIndex = index;
      li.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    });
    li.addEventListener('dragover', (event) => {
      if (state.dragStepIndex < 0 || state.dragStepIndex === index) return;
      event.preventDefault();
      li.classList.add('is-drop-target');
    });
    li.addEventListener('dragleave', () => {
      li.classList.remove('is-drop-target');
    });
    li.addEventListener('drop', async (event) => {
      event.preventDefault();
      li.classList.remove('is-drop-target');
      const from = state.dragStepIndex;
      state.dragStepIndex = -1;
      if (from < 0 || from === index) return;
      await reorderTo(from, index);
    });
    li.addEventListener('dragend', () => {
      state.dragStepIndex = -1;
      li.classList.remove('is-dragging');
      el.timeline.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
    });

    const idx = document.createElement('span');
    idx.className = 'step-index';
    idx.textContent = String(index + 1);

    const body = document.createElement('div');
    body.className = 'step-body';
    const label = document.createElement('span');
    label.className = 'step-label';
    label.textContent = redactText(step.label || `Step ${index + 1}`);
    const sub = document.createElement('span');
    sub.className = 'step-sub';
    const bits = [
      `${scene?.camera?.scale ? scene.camera.scale.toFixed(2) : '1.00'}×`,
      transitionLabel(scene?.transition),
    ];
    if (step.desktop?.appName) bits.push(step.desktop.appName);
    if (step.keystroke?.display) bits.push(`⌨ ${step.keystroke.display}`);
    if (step.piiTypes?.length) bits.push(step.piiTypes.join(', '));
    if (step.regions?.length) bits.push(tr('regionsCount', { n: step.regions.length, s: pluralS(step.regions.length) }));
    if (step.frameId) bits.push(tr('frameOk'));
    sub.textContent = bits.join(' · ');
    body.append(label, sub);

    if (step.piiTypes?.length) {
      const dot = document.createElement('span');
      dot.className = 'pii-dot';
      dot.title = `PII detected: ${step.piiTypes.join(', ')}`;
      label.appendChild(dot);
    }

    const tools = document.createElement('div');
    tools.className = 'step-tools';
    tools.append(
      miniButton('↑', 'Move up', () => reorder(step.id, 'up')),
      miniButton('↓', 'Move down', () => reorder(step.id, 'down')),
      miniButton('✕', 'Delete step', () => dropStep(step.id)),
    );

    li.append(idx, body, tools);
    li.addEventListener('click', (event) => {
      if (event.target.closest('.step-tools')) return;
      goTo(index);
    });
    el.timeline.appendChild(li);
  });
}

function miniButton(label, title, handler) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'mini-btn';
  btn.textContent = label;
  btn.title = title;
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    handler();
  });
  return btn;
}

async function reorder(stepId, direction) {
  pushUndo();
  const currentId = currentStep()?.id;
  const { session, moved } = moveStep(state.session, stepId, direction);
  if (!moved) {
    state.undoStack.pop();
    syncHistoryButtons();
    return;
  }
  state.session = session;
  if (currentId) {
    const idx = session.steps.findIndex((s) => s.id === currentId);
    if (idx >= 0) state.index = idx;
  }
  state.dirty = true;
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

async function reorderTo(fromIndex, toIndex) {
  pushUndo();
  const currentId = currentStep()?.id;
  const { session, moved } = moveStepTo(state.session, fromIndex, toIndex);
  if (!moved) {
    state.undoStack.pop();
    syncHistoryButtons();
    return;
  }
  state.session = session;
  if (currentId) {
    const idx = session.steps.findIndex((s) => s.id === currentId);
    if (idx >= 0) state.index = idx;
  }
  state.dirty = true;
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

async function dropStep(stepId) {
  const step = state.session?.steps?.find((s) => s.id === stepId);
  if (!step) return;
  pushUndo();
  const previousFrameId = step.frameId;
  const { session } = removeStep(state.session, stepId);
  state.session = session;
  state.index = Math.min(state.index, Math.max(0, session.steps.length - 1));
  state.frames = Object.fromEntries(Object.entries(state.frames).filter(([key]) => key !== stepId));
  state.images.delete(stepId);
  state.redactedCache.delete(stepId);
  state.dirty = true;
  if (previousFrameId) {
    await api.send('DELETE_FRAME', { id: previousFrameId }).catch(() => {});
  }
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
  toast(tr('toastStepDeleted'));
}

async function duplicateCurrentStep() {
  const step = currentStep();
  if (!step || !state.session) return;
  pushUndo();
  const { session, duplicated, step: copy } = duplicateStep(state.session, step.id);
  if (!duplicated || !copy) {
    state.undoStack.pop();
    syncHistoryButtons();
    toast('Step limit reached (40 steps max).', 'error');
    return;
  }
  const sourceFrame = state.frames[step.id];
  if (sourceFrame) {
    const saved = await api.send('SAVE_FRAME', {
      sessionId: session.id,
      stepId: copy.id,
      dataUrl: sourceFrame,
      width: copy.viewport?.width || 1280,
      height: copy.viewport?.height || 800,
    });
    if (saved.ok) {
      copy.frameId = saved.frameId;
      state.frames[copy.id] = sourceFrame;
    }
  }
  state.session = session;
  state.index = session.steps.findIndex((s) => s.id === copy.id);
  state.dirty = true;
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
  toast(tr('toastStepDuplicated'));
}

async function replaceCurrentFrame(file) {
  const step = currentStep();
  if (!step || !state.session || !file) return;
  try {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error || new Error('read failed'));
      reader.readAsDataURL(file);
    });
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1920 / Math.max(1, img.naturalWidth));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const webp = canvas.toDataURL('image/webp', 0.85);

    pushUndo();
    const saved = await api.send('SAVE_FRAME', {
      sessionId: state.session.id,
      stepId: step.id,
      dataUrl: webp,
      width: canvas.width,
      height: canvas.height,
      mime: 'image/webp',
      previousFrameId: step.frameId,
    });
    if (!saved.ok) throw new Error(saved.reason || 'save failed');
    step.frameId = saved.frameId;
    step.viewport = { width: canvas.width, height: canvas.height };
    state.frames[step.id] = webp;
    state.images.delete(step.id);
    state.redactedCache.delete(step.id);
    state.dirty = true;
    await persistSession();
    await renderStage();
    renderTimeline();
    toast(tr('toastFrameReplaced'));
  } catch (error) {
    toast(`Could not replace frame: ${error?.message || error}`, 'error');
  }
}

/* -------------------------------- inspector -------------------------------- */

function renderInspector() {
  const step = currentStep();
  const disabled = !step;
  for (const node of [
    el.stepLabel,
    el.stepNote,
    el.stepZoomEnabled,
    el.stepScale,
    el.autoZoom,
    el.stepDuration,
    el.stepHold,
    el.regen,
    el.duplicateStep,
    el.resetRedaction,
  ]) {
    if (node) node.disabled = disabled;
  }
  if (!step) {
    el.regionList.innerHTML = '';
    el.regionCount.textContent = '';
    if (el.stepScaleVal) el.stepScaleVal.textContent = '1.00×';
    if (el.stepTransitionPill) el.stepTransitionPill.textContent = '';
    return;
  }
  const zoomOn = step.zoomEnabled !== false && step.kind !== 'result';
  const scale = zoomOn ? Number(step.scale ?? DEFAULT_MOTION.defaultScale) : 1;
  const tl = buildTimeline(state.session);
  const scene = tl.scenes[state.index];

  el.stepLabel.value = step.label || '';
  el.stepNote.value = step.note || '';
  if (el.stepZoomEnabled) {
    el.stepZoomEnabled.checked = zoomOn;
    el.stepZoomEnabled.disabled = step.kind === 'result';
  }
  el.stepScale.value = String(scale);
  el.stepScale.disabled = !zoomOn || step.kind === 'result';
  if (el.stepScaleVal) el.stepScaleVal.textContent = `${scale.toFixed(2)}×`;
  if (el.stepTransitionPill) el.stepTransitionPill.textContent = transitionLabel(scene?.transition);
  el.stepDuration.value = String(Math.round(step.durationMs ?? DEFAULT_MOTION.durationMs));
  if (el.stepHold) el.stepHold.value = step.holdMs ? String(Math.round(step.holdMs)) : '';

  el.regionCount.textContent = step.regions?.length ? `(${step.regions.length})` : '';
  el.regionList.innerHTML = '';
  (step.regions || []).forEach((region, index) => {
    const li = document.createElement('li');
    li.className = 'region-row';

    const select = document.createElement('select');
    select.className = 'mode-select';
    select.ariaLabel = 'Redaction mode';
    for (const m of ['pixelate', 'blur', 'solid']) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (region.mode === m) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => changeRegionMode(index, select.value));

    const coords = document.createElement('span');
    coords.className = 'coords';
    coords.textContent = `${Math.round(region.x * 100)},${Math.round(region.y * 100)} · ${Math.round(region.w * 100)}×${Math.round(region.h * 100)}`;

    const src = document.createElement('span');
    src.className = region.baked ? 'badge-baked' : 'coords';
    src.textContent = region.baked ? tr('badgeAutoBaked') : region.source === 'auto' ? tr('badgeAuto') : tr('badgeManual');

    const spacer = document.createElement('span');
    spacer.className = 'spacer';

    const del = miniButton('✕', region.baked ? 'Auto-redacted at capture time' : 'Remove region', () => dropRegion(index));
    if (region.baked) del.disabled = true;

    li.addEventListener('mouseenter', () => {
      const box = el.regionLayer.querySelector(`.region-box[data-index="${index}"]`);
      if (box) box.classList.add('is-highlighted');
    });
    li.addEventListener('mouseleave', () => {
      const box = el.regionLayer.querySelector(`.region-box[data-index="${index}"]`);
      if (box) box.classList.remove('is-highlighted');
    });

    li.append(select, coords, src, spacer, del);
    el.regionList.appendChild(li);
  });
  annotationsCtrl.renderInspectorList();
}

async function patchStep(patch, { rerenderInspector = false } = {}) {
  const step = currentStep();
  if (!step) return;
  const { session } = updateStep(state.session, step.id, patch);
  state.session = session;
  state.dirty = true;
  await performStageUpdate();
  if (rerenderInspector) renderInspector();
  renderTimeline();
}

async function performStageUpdate() {
  const step = currentStep();
  if (!step) return;
  await redactedCanvasFor(step);
  await renderStage();
}

el.stepLabel?.addEventListener('focus', () => pushUndo());
el.stepLabel?.addEventListener('input', () => {
  patchStep({ label: el.stepLabel.value });
  scheduleAutosave();
});
el.stepLabel?.addEventListener('blur', () => persistSession());
el.stepNote?.addEventListener('focus', () => pushUndo());
el.stepNote?.addEventListener('input', () => {
  patchStep({ note: el.stepNote.value });
  scheduleAutosave();
});
el.stepNote?.addEventListener('blur', () => persistSession());
el.stepZoomEnabled?.addEventListener('change', async () => {
  const step = currentStep();
  if (!step) return;
  const enabled = Boolean(el.stepZoomEnabled.checked);
  const nextScale = enabled
    ? Math.max(1.25, suggestScaleForStep({ ...step, zoomEnabled: true }, step.viewport || state.session?.viewport))
    : 1;
  pushUndo();
  await patchStep({ zoomEnabled: enabled, scale: nextScale }, { rerenderInspector: true });
  await persistSession();
});
el.stepScale?.addEventListener('pointerdown', () => pushUndo());
el.stepScale?.addEventListener('input', () => {
  const v = Number(el.stepScale.value);
  if (el.stepScaleVal) el.stepScaleVal.textContent = `${v.toFixed(2)}×`;
  patchStep({ scale: v, zoomEnabled: v > 1.04 });
});
el.stepScale?.addEventListener('change', () => persistSession());
el.stepDuration?.addEventListener('change', () => {
  pushUndo();
  patchStep({ durationMs: Number(el.stepDuration.value) });
  persistSession();
});
el.stepHold?.addEventListener('change', () => {
  pushUndo();
  const raw = el.stepHold.value.trim();
  patchStep({ holdMs: raw ? Number(raw) : null });
  persistSession();
});

el.resetRedaction?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step || !step.regions?.length) return;
  const manualCount = step.regions.filter((r) => !r.baked).length;
  if (!manualCount) {
    toast('Only capture-time auto-redactions exist on this step (already baked into pixels).', 'ok', 3800);
    return;
  }
  pushUndo();
  step.regions = step.regions.filter((r) => r.baked);
  state.redactedCache.delete(step.id);
  state.dirty = true;
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
  toast(`Cleared ${manualCount} manual redaction region${manualCount === 1 ? '' : 's'}.`);
});

el.regen?.addEventListener('click', () => el.frameUploadInput?.click());
el.frameUploadInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) await replaceCurrentFrame(file);
});
el.duplicateStep?.addEventListener('click', () => duplicateCurrentStep());

document.addEventListener('paste', async (event) => {
  if (!state.session || !currentStep()) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const item = Array.from(event.clipboardData?.items || []).find((i) => i.type.startsWith('image/'));
  if (!item) return;
  const file = item.getAsFile();
  if (file) {
    event.preventDefault();
    await replaceCurrentFrame(file);
  }
});

/* -------------------------------- playback -------------------------------- */

function sceneFor(index) {
  const step = state.session?.steps?.[index];
  if (!step) return null;
  const camera = computeCamera(step.nx, step.ny, step.scale ?? DEFAULT_MOTION.defaultScale);
  return { step, camera };
}

function sessionCurve() {
  const name = state.session?.motion || el.exportMotion?.value || 'smooth';
  return EASINGS[name] || EASINGS.smooth;
}

async function goTo(index) {
  if (!state.session?.steps?.length) return;
  if (state.playing) stopPlayback();
  const next = clamp(index, 0, state.session.steps.length - 1);
  if (next === state.index) return;
  const prevIndex = state.index;
  const prevStep = state.session.steps[prevIndex] || null;
  state.index = next;
  renderTimeline();
  renderInspector();

  const step = currentStep();
  await redactedCanvasFor(step);
  syncCanvasSize();

  const timeline = buildTimeline(state.session, {
    motion: { easing: state.session.motion || el.exportMotion?.value || 'smooth' },
  });
  const scene = timeline.scenes[next];
  const initial = sampleTimelineState(timeline, scene.startMs);
  renderRegionBoxes(step, initial ? initial.camera : scene.camera);

  cancelAnimationFrame(state.animHandle);
  const start = performance.now();
  const duration = clamp(scene.durationMs || DEFAULT_MOTION.durationMs, 260, 2200);
  let rippleFired = false;
  const tick = (now) => {
    const elapsed = clamp(now - start, 0, duration);
    const st = sampleTimelineState(timeline, scene.startMs + elapsed);
    if (st) {
      drawStage(step, st.camera, prevStep, st.fadeAlpha);
      placeMarkers(step, st.camera, {
        cursorStage: st.cursorStage,
        cursorGesture: st.cursorGesture,
        cursorScale: st.cursorScale,
        cursorTiltDeg: st.cursorTiltDeg,
      });
      placeTargetGlow(step, st.camera, st.targetHighlightAlpha);
      positionRegionBoxes(step, st.camera);
      if (st.showCursor && st.t >= 0.82 && !rippleFired) {
        rippleFired = true;
        fireStageRipples(st.targetStage);
      }
    }
    if (elapsed < duration) state.animHandle = requestAnimationFrame(tick);
    else {
      drawStage(step, scene.camera);
      placeMarkers(step, scene.camera);
      placeTargetGlow(step, scene.camera, step.kind === 'result' ? 0 : 0.72);
      positionRegionBoxes(step, scene.camera);
    }
  };
  state.animHandle = requestAnimationFrame(tick);

  el.captionBadge.textContent = String(next + 1);
  el.captionText.textContent = redactText(step.label || `Step ${next + 1}`);
  updateTransport();
}

function updateTransport() {
  const total = state.session?.steps?.length || 0;
  el.counter.textContent = `${total ? state.index + 1 : 0} / ${total}`;
  el.scrubFill.style.width = total ? `${((state.index + 1) / total) * 100}%` : '0%';
  el.prev.disabled = state.index <= 0;
  el.next.disabled = state.index >= total - 1;
  el.play.disabled = total === 0;
  el.play.textContent = state.playing ? tr('btnPause') : tr('btnPlay');
  const timeline = buildTimeline(state.session || { steps: [] });
  el.duration.textContent = total ? formatDuration(timeline.totalMs) : '';
}

function playTimelineReset() {
  stopPlayback();
  state.index = 0;
  renderTimeline();
  renderInspector();
  renderStage();
  updateTransport();
}

async function startPlayback() {
  if (!state.session?.steps?.length) return;
  stopPlayback();
  state.playing = true;
  if (el.play) el.play.textContent = tr('btnPause');

  // Pre-bake redacted canvases for every step so continuous 60fps playback never stutters.
  for (const s of state.session.steps) {
    await redactedCanvasFor(s);
  }
  if (!state.playing || !state.session) return;

  const timeline = buildTimeline(state.session, {
    motion: { easing: state.session.motion || el.exportMotion?.value || 'smooth' },
  });
  if (!timeline.scenes.length) {
    stopPlayback();
    return;
  }

  const startIndex = state.index >= state.session.steps.length - 1 ? 0 : state.index;
  const startOffsetMs = timeline.scenes[startIndex]?.startMs || 0;
  const wallStart = performance.now();
  let lastSceneIdx = -1;
  let lastRippleScene = -1;

  const tick = (now) => {
    if (!state.playing || !state.session) return;
    const playheadMs = startOffsetMs + (now - wallStart);
    if (playheadMs >= timeline.totalMs) {
      const lastIdx = state.session.steps.length - 1;
      state.index = lastIdx;
      stopPlayback();
      renderTimeline();
      renderInspector();
      renderStage();
      return;
    }

    const st = sampleTimelineState(timeline, playheadMs);
    if (st) {
      const step = state.session.steps[st.sceneIndex];
      const prevStep = st.prevIndex >= 0 ? state.session.steps[st.prevIndex] : null;
      if (st.sceneIndex !== lastSceneIdx) {
        lastSceneIdx = st.sceneIndex;
        state.index = st.sceneIndex;
        syncCanvasSize();
        renderRegionBoxes(step, st.camera);
        renderTimeline();
        renderInspector();
        el.captionBadge.textContent = String(st.sceneIndex + 1);
        el.captionText.textContent = redactText(step.label || `Step ${st.sceneIndex + 1}`);
        el.counter.textContent = `${st.sceneIndex + 1} / ${state.session.steps.length}`;
      }
      el.scrubFill.style.width = `${clamp((playheadMs / Math.max(1, timeline.totalMs)) * 100, 0, 100)}%`;

      drawStage(step, st.camera, prevStep, st.fadeAlpha);
      placeMarkers(step, st.camera, {
        cursorStage: st.cursorStage,
        cursorGesture: st.cursorGesture,
        cursorScale: st.cursorScale,
        cursorTiltDeg: st.cursorTiltDeg,
      });
      placeTargetGlow(step, st.camera, st.targetHighlightAlpha);
      positionRegionBoxes(step, st.camera);

      if (st.showCursor && st.t >= 0.82 && lastRippleScene !== st.sceneIndex) {
        lastRippleScene = st.sceneIndex;
        fireStageRipples(st.targetStage);
      }
    }
    state.animHandle = requestAnimationFrame(tick);
  };
  state.animHandle = requestAnimationFrame(tick);
}

function stopPlayback() {
  state.playing = false;
  clearTimeout(state.playTimer);
  cancelAnimationFrame(state.animHandle);
  if (el.play) el.play.textContent = tr('btnPlay');
}

el.play?.addEventListener('click', () => {
  if (state.playing) stopPlayback();
  else startPlayback();
});
el.prev?.addEventListener('click', () => goTo(state.index - 1));
el.next?.addEventListener('click', () => goTo(state.index + 1));
el.scrub?.addEventListener('click', (event) => {
  const total = state.session?.steps?.length || 0;
  if (!total) return;
  const rect = el.scrub.getBoundingClientRect();
  const frac = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
  goTo(Math.floor(frac * total));
});

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      undo();
      return;
    }
    if ((key === 'z' && event.shiftKey) || key === 'y') {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      event.preventDefault();
      redo();
      return;
    }
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement) return;
  if (!state.session) return;
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    goTo(state.index + 1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    goTo(state.index - 1);
  } else if (event.key === ' ') {
    event.preventDefault();
    if (state.playing) stopPlayback();
    else startPlayback();
  } else if (event.key === 'b' || event.key === 'B') {
    beginDraw(state.drawMode);
  } else if (event.key === 't' || event.key === 'T') {
    setTool('hotspot');
  } else if (event.key === 'r' || event.key === 'R') {
    setTool('ann-rect');
  } else if (event.key === 'a' || event.key === 'A') {
    setTool('ann-arrow');
  } else if (event.key === 'n' || event.key === 'N') {
    setTool('ann-badge');
  } else if (event.key === 'h' || event.key === 'H') {
    setTool('ann-highlight');
  } else if (event.key === 'x' || event.key === 'X') {
    setTool('ann-text');
  } else if (event.key === 'v' || event.key === 'V') {
    setTool('select');
  }
});

/* --------------------------------- export --------------------------------- */

el.exportMotion?.addEventListener('change', async () => {
  if (!state.session) return;
  pushUndo();
  state.session.motion = el.exportMotion.value || 'smooth';
  state.dirty = true;
  await persistSession();
  toast(`Motion curve set to ${state.session.motion}.`);
});

el.exportStageStyle?.addEventListener('change', async () => {
  if (!state.session) return;
  pushUndo();
  state.session.stageStyle = el.exportStageStyle.value === 'bleed' ? 'bleed' : 'framed';
  state.dirty = true;
  syncStageShell();
  await renderStage();
  await persistSession();
  toast(state.session.stageStyle === 'framed' ? 'Stage set to Framed backdrop.' : 'Stage set to Full bleed.');
});

function exportOptions() {
  return {
    mode: 'full',
    lang: state.lang,
    stageStyle: el.exportStageStyle?.value || state.session?.stageStyle || 'framed',
    director: activeDirector(),
    theme: el.exportTheme?.value || 'auto',
    autoplay: Boolean(el.exportAutoplay?.checked),
    showLabels: el.exportLabels?.checked !== false,
    watermark: el.exportHideFooter?.checked ? false : undefined,
    motion: { easing: el.exportMotion?.value || state.session?.motion || 'smooth' },
    frames: {},
  };
}

/**
 * Builds the frame map for the export, applying every redaction region to the
 * actual pixels. Returns extra stats so the UI can prove the redaction happened.
 */
async function buildExportFrames(session, { verify = true } = {}) {
  const frames = {};
  const stats = [];
  const steps = session.steps || [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const url = state.frames[step.id];
    if (!url) continue;
    const img = await imageForStep(step);
    if (!img) continue;

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: verify });
    ctx.drawImage(img, 0, 0);

    let report = { total: 0, changed: 0, ratio: 0 };
    if (step.regions?.length) {
      const before = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const working = { data: new Uint8ClampedArray(before.data), width: canvas.width, height: canvas.height };
      applyRedactions(working, step.regions, {});
      const after = new ImageData(working.data, canvas.width, canvas.height);
      ctx.putImageData(after, 0, 0);
      if (verify) report = redactionCoverage(before, after, step.regions);
    }

    frames[step.id] = canvas.toDataURL('image/webp', 0.86);
    stats.push({ step: i + 1, regions: step.regions?.length || 0, report });
    if (i % 2 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return { frames, stats };
}

async function exportHtml({ mode = 'full' } = {}) {
  if (!state.session) return;
  showProgress(tr('toastBaking'));
  try {
    const { frames, stats } = await buildExportFrames(state.session, { verify: el.exportVerify?.checked !== false });
    setProgress(0.6, tr('toastPackagingHtml'));

    const options = exportOptions();
    options.mode = mode;
    options.frames = frames;
    const html = exportInteractiveHtml(state.session, options);
    const size = estimateExportSize(html);
    const name = `${slugify(state.session.title)}${mode === 'embed' ? '-embed' : ''}.html`;
    const fileSave = await download(name, html, 'text/html');
    if (fileSave?.cancelled) return;

    const rewritten = stats.reduce((sum, s) => sum + (s.report?.changed || 0), 0);
    const covered = stats.reduce((sum, s) => sum + (s.report?.total || 0), 0);
    const pct = covered ? Math.round((rewritten / covered) * 100) : 0;
    setProgress(1, 'Done');
    toast(
      tr('toastExportedHtml', { name, kb: size.kb, frames: stats.length }) +
        (covered ? ` · ${pct}%` : ''),
      'ok',
      5200,
    );
  } catch (error) {
    toast(`Export failed: ${error?.message || error}`, 'error', 6000);
  } finally {
    hideProgress();
  }
}

/**
 * Maps timeline scene index -> decoded frame image. Shared by GIF and MP4.
 */
function buildSceneImages(session, images) {
  const sceneImages = {};
  (session.steps || []).forEach((step, index) => {
    const img = images[step.id];
    if (img) sceneImages[index] = img;
  });
  return sceneImages;
}

async function exportGif() {
  if (!state.session) return;
  showProgress(tr('toastRenderingGif'));
  state.cancelExport = false;
  try {
    const { frames } = await buildExportFrames(state.session, { verify: false });
    const images = {};
    for (const [stepId, url] of Object.entries(frames)) images[stepId] = await loadImage(url);

    const session = state.session;
    const presetKey = el.exportPreset?.value || 'balanced';
    const preset = GIF_PRESETS[presetKey] || GIF_PRESETS.balanced;
    const timeline = buildTimeline(session, {
      motion: { easing: el.exportMotion?.value || session.motion || 'smooth' },
    });
    if (!timeline.scenes.length) throw new Error('nothing to render');
    const sceneImages = buildSceneImages(session, images);

    const gifW = preset.width;
    const gifH = Math.max(2, Math.round(gifW * ((session.viewport?.height || 800) / (session.viewport?.width || 1280))));

    const canvas = document.createElement('canvas');
    canvas.width = gifW;
    canvas.height = gifH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const totalFrames = Math.min(preset.maxFrames, Math.max(2, Math.round((timeline.totalMs / 1000) * preset.fps)));
    // GIF delays are in centiseconds and must be uniform, otherwise the animation
    // plays at the wrong speed. Round once, then hand the same value to every frame.
    const frameDelayMs = Math.max(20, Math.round(timeline.totalMs / totalFrames));
    const showLabels = el.exportLabels?.checked !== false;

    const stageStyle = el.exportStageStyle?.value || session.stageStyle || 'framed';
    const director = activeDirector();
    const encoder = new GifEncoder(gifW, gifH, { delayMs: frameDelayMs, dither: preset.dither });
    for (let f = 0; f < totalFrames; f += 1) {
      if (state.cancelExport) throw new Error('cancelled');
      const tMs = Math.min((f / totalFrames) * timeline.totalMs, timeline.totalMs - 1);
      drawTimelineFrame(ctx, timeline, sceneImages, tMs, gifW, gifH, { showLabels, stageStyle, director });
      const data = ctx.getImageData(0, 0, gifW, gifH);
      encoder.addFrame(data.data, frameDelayMs);
      setProgress((f / totalFrames) * 0.92, `Rendering GIF frame ${f + 1} / ${totalFrames}…`);
      if (f % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }

    setProgress(0.96, 'Writing GIF…');
    const bytes = encoder.finish();
    const fileSave = await download(`${slugify(state.session.title)}.gif`, new Blob([bytes], { type: 'image/gif' }));
    if (fileSave?.cancelled) return;
    setProgress(1, 'Done');
    const seconds = (totalFrames * frameDelayMs) / 1000;
    toast(
      tr('toastExportedGif', {
        preset: presetKey,
        kb: Math.round(bytes.length / 1024),
        frames: totalFrames,
        sec: seconds.toFixed(1),
      }),
      'ok',
      4600,
    );
  } catch (error) {
    toast(`GIF export failed: ${error?.message || error}`, 'error', 6000);
  } finally {
    hideProgress();
  }
}

async function exportMp4() {
  if (!state.session) return;
  if (typeof VideoEncoder === 'undefined') {
    toast('This Chrome build has no WebCodecs. Use the GIF export instead.', 'error', 5200);
    return;
  }
  showProgress(tr('toastEncodingMp4'));
  state.cancelExport = false;
  try {
    const { frames } = await buildExportFrames(state.session, { verify: false });
    const images = {};
    for (const [stepId, url] of Object.entries(frames)) images[stepId] = await loadImage(url);

    const session = state.session;
    const presetKey = el.exportPreset?.value || 'balanced';
    const preset = MP4_PRESETS[presetKey] || MP4_PRESETS.balanced;
    const timeline = buildTimeline(session, {
      motion: { easing: el.exportMotion?.value || session.motion || 'smooth' },
    });
    const sceneImages = buildSceneImages(session, images);

    const srcW = session.viewport?.width || 1280;
    const srcH = session.viewport?.height || 800;
    const width = Math.min(preset.maxWidth, srcW);
    const evenW = Math.max(2, width - (width % 2));
    const evenH = Math.max(2, Math.round((srcH / srcW) * evenW) & ~1);

    const bytes = await renderMp4(timeline, {
      width: evenW,
      height: evenH,
      fps: preset.fps,
      bitrate: Math.min(16_000_000, Math.round(evenW * evenH * preset.fps * preset.bpp)),
      showLabels: el.exportLabels?.checked !== false,
      stageStyle: el.exportStageStyle?.value || session.stageStyle || 'framed',
      director: activeDirector(),
      frames: sceneImages,
      shouldCancel: () => state.cancelExport,
      onProgress: (p) => setProgress(p, `Encoding MP4… ${Math.round(p * 100)}%`),
    });

    const fileSave = await download(`${slugify(state.session.title)}.mp4`, new Blob([bytes], { type: 'video/mp4' }));
    if (fileSave?.cancelled) return;
    setProgress(1, 'Done');
    toast(tr('toastExportedMp4', { preset: presetKey, mb: (bytes.length / (1024 * 1024)).toFixed(1) }), 'ok', 4600);
  } catch (error) {
    toast(`MP4 export failed: ${error?.message || error}`, 'error', 6000);
  } finally {
    hideProgress();
  }
}

async function exportJson() {
  if (!state.session) return;
  const fileSave = await download(`${slugify(state.session.title)}.json`, exportSessionJson(state.session), 'application/json');
  if (fileSave?.cancelled) return;
  toast(tr('toastExportedJson'));
}

async function exportBundle() {
  if (!state.session) return;
  showProgress(tr('toastWorking'));
  try {
    const { frames } = await buildExportFrames(state.session, { verify: false });
    const json = exportSessionJson(state.session, { frames });
    const name = `${slugify(state.session.title)}.clickdemo.json`;
    const fileSave = await download(name, json, 'application/json');
    if (fileSave?.cancelled) return;
    toast(tr('toastExportedBundle', { name, frames: Object.keys(frames).length }), 'ok', 4600);
  } catch (error) {
    toast(`Bundle export failed: ${error?.message || error}`, 'error', 5000);
  } finally {
    hideProgress();
  }
}

async function copySnippet(kind) {
  if (!state.session) return;
  const slug = slugify(state.session.title);
  const safeTitle = redactText(state.session.title || 'Interactive demo').replace(/"/g, '&quot;');
  const snippet =
    kind === 'copy-embed'
      ? `<iframe src="./${slug}-embed.html" title="${safeTitle}" width="100%" height="520" style="border:0;border-radius:12px" loading="lazy"></iframe>`
      : `![${redactText(state.session.title || 'Product demo')}](./${slug}.gif)`;
  try {
    await navigator.clipboard.writeText(snippet);
    toast(kind === 'copy-embed' ? tr('toastCopiedEmbed') : tr('toastCopiedMd'));
  } catch {
    toast(`Snippet: ${snippet}`, 'ok', 6000);
  }
}

el.exportHtml?.addEventListener('click', () => exportHtml({ mode: 'full' }));

el.exportMore?.addEventListener('click', (event) => {
  event.stopPropagation();
  const open = el.exportMenu.hidden;
  el.exportMenu.hidden = !open;
  el.exportMore.setAttribute('aria-expanded', open ? 'true' : 'false');
});

document.addEventListener('click', (event) => {
  if (!el.exportMenu || el.exportMenu.hidden) return;
  if (event.target.closest('.menu-wrap')) return;
  el.exportMenu.hidden = true;
  el.exportMore.setAttribute('aria-expanded', 'false');
});

async function buildAnnotatedBlogCanvases(session) {
  const { frames } = await buildExportFrames(session, { verify: false });
  const steps = session.steps || [];
  const canvases = [];
  const dataUrls = {};
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    const url = frames[step.id];
    if (!url) {
      canvases.push(null);
      continue;
    }
    const img = await loadImage(url);
    const canvas = renderAnnotatedFrameCanvas(img, step, {
      showHotspot: true,
      cropMode: state.blogCropMode || 'full',
    });
    canvases.push(canvas);
    dataUrls[step.id] = canvas.toDataURL('image/webp', 0.88);
  }
  return { canvases, dataUrls };
}

async function exportMarkdownBundle() {
  if (!state.session) return;
  showProgress(tr('toastBaking'));
  try {
    const { dataUrls } = await buildAnnotatedBlogCanvases(state.session);
    const pkg = buildMarkdownBlogPackage(state.session, {
      frames: dataUrls,
      lang: state.lang,
      assetPrefix: './assets/',
    });
    const assets = pkg.assets
      .map((item) => {
        const url = dataUrls[item.stepId] || '';
        const comma = url.indexOf(',');
        const base64 = comma >= 0 ? url.slice(comma + 1) : '';
        return { filename: item.filename, base64 };
      })
      .filter((a) => a.base64);

    const res = await api.send('EXPORT_MARKDOWN_BUNDLE', {
      slug: pkg.slug,
      markdown: pkg.markdown,
      assets,
    });
    if (res?.cancelled) return;
    if (!res?.ok) throw new Error(res?.message || res?.reason || 'export failed');

    if (res.markdownPath) {
      toast(tr('toastExportedBlogMd', { assets: res.assetCount ?? assets.length, path: res.dir || res.markdownPath }), 'ok', 5200);
    } else {
      toast(tr('toastExportedBlogMdSingle', { name: pkg.filename }), 'ok', 4200);
    }
  } catch (error) {
    toast(`Markdown export failed: ${error?.message || error}`, 'error', 5000);
  } finally {
    hideProgress();
  }
}

async function copyRichBlogArticle() {
  if (!state.session) return;
  showProgress(tr('toastBaking'));
  try {
    const { canvases } = await buildAnnotatedBlogCanvases(state.session);
    const pngDataUrls = {};
    (state.session.steps || []).forEach((step, idx) => {
      if (canvases[idx]) pngDataUrls[step.id] = canvases[idx].toDataURL('image/png');
    });
    const html = buildRichBlogHtml(state.session, pngDataUrls, {
      lang: state.lang,
      hideFooter: Boolean(el.exportHideFooter?.checked),
    });
    const pkg = buildMarkdownBlogPackage(state.session, {
      frames: pngDataUrls,
      lang: state.lang,
    });

    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([pkg.markdown], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      toast(tr('toastCopiedBlogRich'), 'ok', 4800);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(pkg.markdown);
      toast(tr('toastCopiedBlogMdFallback'), 'ok', 4200);
    } else {
      throw new Error('Clipboard API unavailable');
    }
  } catch (error) {
    toast(`Copy failed: ${error?.message || error}`, 'error', 5000);
  } finally {
    hideProgress();
  }
}

async function exportLongGuidePng() {
  if (!state.session) return;
  showProgress(tr('toastBaking'));
  try {
    const { canvases } = await buildAnnotatedBlogCanvases(state.session);
    const guideCanvas = renderLongGuideCanvas(state.session, canvases, {
      lang: state.lang,
      theme: resolveEffectiveTheme(state.theme),
      hideFooter: Boolean(el.exportHideFooter?.checked),
    });
    const blob = await new Promise((resolve) => guideCanvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG encoding failed');
    const name = `${slugify(state.session.title)}-guide.png`;
    const saved = await download(name, blob, 'image/png');
    if (saved?.cancelled) return;
    toast(tr('toastExportedLongGuide', { name, kb: Math.round(blob.size / 1024) }), 'ok', 5000);
  } catch (error) {
    toast(`Long PNG export failed: ${error?.message || error}`, 'error', 5000);
  } finally {
    hideProgress();
  }
}

const annotationsCtrl = createAnnotationController({
  stage: el.stage,
  previewSvg: el.annPreviewSvg,
  colorBar: el.annColors,
  listEl: el.annList,
  countEl: el.annCount,
  clearBtn: el.clearAnnBtn,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    state.dirty = true;
  },
  getCurrentStep: currentStep,
  getTool: () => state.tool,
  getActiveCamera: activeCamera,
  stagePointFromEvent,
  stageToImage,
  pushUndo,
  persistSession,
  renderStage,
  renderTimeline,
  tr,
  toast,
});

const blogViewCtrl = createBlogViewController({
  container: el.blogView,
  getSession: () => state.session,
  setSession: (next) => {
    state.session = next;
    state.dirty = true;
  },
  getLang: () => state.lang,
  getCropMode: () => state.blogCropMode,
  setCropMode: (mode) => {
    state.blogCropMode = ['full', 'focus', 'loupe'].includes(mode) ? mode : 'full';
  },
  getRedactedCanvasFor: async (step) => {
    const cached = await redactedCanvasFor(step);
    return cached?.canvas || (await imageForStep(step));
  },
  pushUndo,
  persistSession,
  scheduleAutosave,
  renderEditor,
  renderTimeline,
  renderInspector,
  jumpToDemoStep: (idx) => {
    setViewMode('demo');
    goTo(idx).catch(() => {});
  },
  onExportMarkdownBundle: exportMarkdownBundle,
  onCopyRichArticle: copyRichBlogArticle,
  onExportLongGuide: exportLongGuidePng,
  tr,
  toast,
});

el.exportMenu?.addEventListener('click', (event) => {
  const target = event.target.closest('[data-export]');
  if (!target) return;
  el.exportMenu.hidden = true;
  el.exportMore.setAttribute('aria-expanded', 'false');
  const kind = target.dataset.export;
  if (kind === 'blog-md') exportMarkdownBundle();
  else if (kind === 'blog-copy') copyRichBlogArticle();
  else if (kind === 'blog-png') exportLongGuidePng();
  else if (kind === 'html-embed') exportHtml({ mode: 'embed' });
  else if (kind === 'gif') exportGif();
  else if (kind === 'mp4') exportMp4();
  else if (kind === 'bundle') exportBundle();
  else if (kind === 'json') exportJson();
  else if (kind === 'copy-embed' || kind === 'copy-md') copySnippet(kind);
});

el.progressCancel?.addEventListener('click', () => {
  state.cancelExport = true;
  hideProgress();
});

/* ------------------------------ AI Director UI ----------------------------- */

function syncAiModal() {
  const dir = activeDirector();
  const curStyle = resolveCursorStyle(dir);
  el.wallpaperSwatches?.querySelectorAll('[data-backdrop]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.backdrop === dir.backdrop.preset);
  });
  el.cursorPresets?.querySelectorAll('[data-cursor-preset]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.cursorPreset === dir.cursor.preset);
  });
  if (el.dirWindowChrome) el.dirWindowChrome.checked = Boolean(dir.backdrop.windowChrome);
  if (el.dirSpotlight) el.dirSpotlight.checked = Boolean(dir.spotlight.enabled);
  if (el.dirCalloutStyle) el.dirCalloutStyle.value = dir.callout.style || 'floating';
  if (el.dirCalloutPlacement) el.dirCalloutPlacement.value = dir.callout.placement || 'auto';
  if (el.dirCalloutTheme) el.dirCalloutTheme.value = dir.callout.theme || 'dark-glass';
  if (el.dirIntroTitle) el.dirIntroTitle.value = dir.intro.enabled ? dir.intro.title : '';
  if (el.dirOutroTitle) el.dirOutroTitle.value = dir.outro.enabled ? dir.outro.title : '';
  if (el.dirCurSize) el.dirCurSize.value = String(dir.cursor.size);
  if (el.dirCurSizeVal) el.dirCurSizeVal.textContent = `${dir.cursor.size.toFixed(2)}×`;
  if (el.dirCurFill) el.dirCurFill.value = curStyle.fillColor;
  if (el.dirCurStroke) el.dirCurStroke.value = curStyle.strokeColor;
  if (el.dirCurClick) el.dirCurClick.value = curStyle.clickColor;
  if (el.dirCurRipple) el.dirCurRipple.value = dir.cursor.ripple || 'double';
  if (el.dirMotionPreset) el.dirMotionPreset.value = dir.pacing.preset || 'apple-keynote';
  if (el.dirSpeed) el.dirSpeed.value = String(dir.pacing.speed);
  if (el.dirSpeedVal) el.dirSpeedVal.textContent = `${dir.pacing.speed.toFixed(1)}×`;
  if (el.dirCapPos) el.dirCapPos.value = dir.caption.position || 'bottom-center';
  if (el.dirCapCustomRow) el.dirCapCustomRow.hidden = dir.caption.position !== 'custom';
  if (el.dirCapX) el.dirCapX.value = String(dir.caption.customX);
  if (el.dirCapY) el.dirCapY.value = String(dir.caption.customY);
  if (el.dirCapFs) el.dirCapFs.value = String(dir.caption.fontSize);
  if (el.dirCapFsVal) el.dirCapFsVal.textContent = `${dir.caption.fontSize}px`;
  if (el.dirCapFw) el.dirCapFw.value = String(dir.caption.fontWeight);
  if (el.dirCapFg) el.dirCapFg.value = dir.caption.textColor;
  if (el.dirCapBg) el.dirCapBg.value = dir.caption.bgColor;
  if (el.dirCapOpacity) el.dirCapOpacity.value = String(dir.caption.bgOpacity);
}

document.querySelectorAll('[data-dir-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.dirTab;
    document.querySelectorAll('[data-dir-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.dirTab === tab));
    document.querySelectorAll('[data-dir-pane]').forEach((p) => { p.hidden = p.dataset.dirPane !== tab; });
  });
});

function openAiModal() {
  if (!state.session || !el.aiModal) return;
  syncAiModal();
  el.aiModal.hidden = false;
}

function closeAiModal() {
  if (el.aiModal) el.aiModal.hidden = true;
}

async function patchDirector(updater) {
  if (!state.session) return;
  pushUndo();
  const nextDir = activeDirector();
  updater(nextDir);
  state.session.director = normalizeDirector(nextDir, { stageStyle: state.session.stageStyle });
  state.session.stageStyle = state.session.director.backdrop.preset === 'none' ? 'bleed' : 'framed';
  if (el.exportStageStyle) el.exportStageStyle.value = state.session.stageStyle;
  state.dirty = true;
  syncAiModal();
  syncStageShell();
  await renderStage();
  await persistSession();
}

el.aiDirectorBtn?.addEventListener('click', openAiModal);
el.aiCloseX?.addEventListener('click', closeAiModal);
el.aiCloseBtn?.addEventListener('click', closeAiModal);
el.aiModal?.addEventListener('click', (event) => {
  if (event.target === el.aiModal) closeAiModal();
});

el.wallpaperSwatches?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-backdrop]');
  if (!btn) return;
  patchDirector((dir) => { dir.backdrop.preset = btn.dataset.backdrop || 'aurora'; });
});

el.dirWindowChrome?.addEventListener('change', () => {
  patchDirector((dir) => { dir.backdrop.windowChrome = Boolean(el.dirWindowChrome.checked); });
});

el.dirSpotlight?.addEventListener('change', () => {
  patchDirector((dir) => { dir.spotlight.enabled = Boolean(el.dirSpotlight.checked); });
});

el.dirCalloutStyle?.addEventListener('change', () => {
  patchDirector((dir) => { dir.callout.style = el.dirCalloutStyle.value || 'floating'; });
});
el.dirCalloutPlacement?.addEventListener('change', () => {
  patchDirector((dir) => { dir.callout.placement = el.dirCalloutPlacement.value || 'auto'; });
});
el.dirCalloutTheme?.addEventListener('change', () => {
  patchDirector((dir) => { dir.callout.theme = el.dirCalloutTheme.value || 'dark-glass'; });
});

el.cursorPresets?.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-cursor-preset]');
  if (!btn) return;
  const id = btn.dataset.cursorPreset;
  if (!CURSOR_PRESETS[id]) return;
  patchDirector((dir) => {
    dir.cursor.preset = id;
    dir.cursor.fillColor = '';
    dir.cursor.strokeColor = '';
    dir.cursor.clickColor = '';
  });
});
el.dirCurSize?.addEventListener('input', () => {
  const v = Number(el.dirCurSize.value);
  if (el.dirCurSizeVal) el.dirCurSizeVal.textContent = `${v.toFixed(2)}×`;
  patchDirector((dir) => { dir.cursor.size = v; });
});
el.dirCurFill?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.fillColor = el.dirCurFill.value; }));
el.dirCurStroke?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.strokeColor = el.dirCurStroke.value; }));
el.dirCurClick?.addEventListener('input', () => patchDirector((dir) => { dir.cursor.clickColor = el.dirCurClick.value; }));
el.dirCurRipple?.addEventListener('change', () => patchDirector((dir) => { dir.cursor.ripple = el.dirCurRipple.value; }));

el.dirMotionPreset?.addEventListener('change', () => {
  const id = el.dirMotionPreset.value;
  const preset = MOTION_PRESETS[id];
  if (!preset) return;
  patchDirector((dir) => { dir.pacing.preset = id; });
  if (state.session) {
    state.session.motion = preset.easing;
    if (el.exportMotion) el.exportMotion.value = preset.easing;
    updateTransport();
  }
});
el.dirSpeed?.addEventListener('input', () => {
  const v = Number(el.dirSpeed.value);
  if (el.dirSpeedVal) el.dirSpeedVal.textContent = `${v.toFixed(1)}×`;
  patchDirector((dir) => { dir.pacing.speed = v; });
  updateTransport();
});

el.dirCapPos?.addEventListener('change', () => patchDirector((dir) => { dir.caption.position = el.dirCapPos.value; }));
el.dirCapX?.addEventListener('change', () => patchDirector((dir) => { dir.caption.customX = Number(el.dirCapX.value); }));
el.dirCapY?.addEventListener('change', () => patchDirector((dir) => { dir.caption.customY = Number(el.dirCapY.value); }));
el.dirCapFs?.addEventListener('input', () => {
  const v = Number(el.dirCapFs.value);
  if (el.dirCapFsVal) el.dirCapFsVal.textContent = `${v}px`;
  patchDirector((dir) => { dir.caption.fontSize = v; });
});
el.dirCapFw?.addEventListener('change', () => patchDirector((dir) => { dir.caption.fontWeight = Number(el.dirCapFw.value); }));
el.dirCapFg?.addEventListener('input', () => patchDirector((dir) => { dir.caption.textColor = el.dirCapFg.value; }));
el.dirCapBg?.addEventListener('input', () => patchDirector((dir) => { dir.caption.bgColor = el.dirCapBg.value; }));
el.dirCapOpacity?.addEventListener('input', () => patchDirector((dir) => { dir.caption.bgOpacity = Number(el.dirCapOpacity.value); }));

el.mcpCopyBtn?.addEventListener('click', async () => {
  const text = el.mcpSnippet?.textContent || '';
  try {
    await navigator.clipboard.writeText(text);
    toast(tr('toastMcpCopied'));
  } catch {
    toast(tr('toastMcpCopied'));
  }
});

el.dirIntroTitle?.addEventListener('change', () => {
  const title = el.dirIntroTitle.value.trim();
  patchDirector((dir) => {
    dir.intro.title = title;
    dir.intro.enabled = Boolean(title);
  });
});

el.dirOutroTitle?.addEventListener('change', () => {
  const title = el.dirOutroTitle.value.trim();
  patchDirector((dir) => {
    dir.outro.title = title;
    dir.outro.enabled = Boolean(title);
  });
});

el.aiCopyBtn?.addEventListener('click', async () => {
  if (!state.session) return;
  const prompt = buildAiDirectorPrompt(state.session, {
    lang: state.lang,
    goal: el.aiGoal?.value || '',
  });
  try {
    await navigator.clipboard.writeText(prompt);
    toast(tr('toastAiCopied'));
  } catch {
    if (el.aiJsonInput) el.aiJsonInput.value = prompt;
    toast(tr('toastAiCopied'));
  }
});

el.aiApplyBtn?.addEventListener('click', async () => {
  if (!state.session) return;
  const raw = el.aiJsonInput?.value || '';
  const result = applyDirectorPatch(state.session, raw);
  if (!result.ok) {
    toast(tr('toastAiInvalid', { err: result.error || 'invalid_json' }), 'error', 5000);
    return;
  }
  pushUndo();
  state.session = result.session;
  state.dirty = true;
  if (el.exportMotion) el.exportMotion.value = state.session.motion || 'smooth';
  if (el.exportStageStyle) el.exportStageStyle.value = state.session.stageStyle || 'framed';
  await persistSession();
  syncAiModal();
  syncStageShell();
  renderEditor();
  renderTimeline();
  renderInspector();
  await renderStage();
  if (el.aiJsonInput) el.aiJsonInput.value = '';
  closeAiModal();
  toast(tr('toastAiApplied', { steps: result.summary.stepsUpdated, backdrop: result.summary.backdrop }), 'ok', 4800);
});

/* ------------------------------ sample generator --------------------------- */

function paintSampleFrame(title, subtitle, highlightBox, showModal = false) {
  const W = 1280;
  const H = 800;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const c = cv.getContext('2d');

  // Crisp light SaaS dashboard backdrop
  c.fillStyle = '#f8fafc';
  c.fillRect(0, 0, W, H);
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, W, 64);
  c.fillStyle = '#e2e8f0';
  c.fillRect(0, 64, W, 1);

  c.fillStyle = '#0f172a';
  c.font = '700 20px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Acme Cloud', 36, 39);
  c.fillStyle = '#64748b';
  c.font = '500 14px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Dashboard     Billing     Team     API Keys', 200, 38);

  // Card
  c.fillStyle = '#ffffff';
  c.strokeStyle = '#e2e8f0';
  c.lineWidth = 1.5;
  c.fillRect(220, 118, 840, 560);
  c.strokeRect(220, 118, 840, 560);

  c.fillStyle = '#0f172a';
  c.font = '700 26px ui-sans-serif, system-ui, sans-serif';
  c.fillText(title, 268, 178);
  c.fillStyle = '#64748b';
  c.font = '400 15px ui-sans-serif, system-ui, sans-serif';
  c.fillText(subtitle, 268, 208);

  // Field 1: Email
  c.fillStyle = '#475569';
  c.font = '600 13px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Teammate email', 268, 272);
  c.fillStyle = '#f8fafc';
  c.strokeStyle = '#cbd5e1';
  c.fillRect(268, 286, 744, 46);
  c.strokeRect(268, 286, 744, 46);
  c.fillStyle = '#0f172a';
  c.font = '500 16px ui-sans-serif, system-ui, sans-serif';
  c.fillText('alice@acme.dev', 286, 315);

  // Field 2: API Key
  c.fillStyle = '#475569';
  c.font = '600 13px ui-sans-serif, system-ui, sans-serif';
  c.fillText('Production webhook secret', 268, 376);
  c.fillStyle = '#f8fafc';
  c.fillRect(268, 390, 744, 46);
  c.strokeRect(268, 390, 744, 46);
  c.fillStyle = '#0f172a';
  c.font = '500 15px ui-monospace, monospace';
  c.fillText('sk_live_sample_redacted_demo_key_9988', 286, 419);

  // Primary CTA button
  c.fillStyle = showModal ? '#10b981' : '#0ea5e9';
  c.fillRect(268, 486, 210, 48);
  c.fillStyle = '#ffffff';
  c.font = '700 15px ui-sans-serif, system-ui, sans-serif';
  c.fillText(showModal ? 'Invite sent ✓' : 'Send workspace invite', 292, 516);

  if (highlightBox) {
    c.strokeStyle = '#0ea5e9';
    c.lineWidth = 2.5;
    c.strokeRect(highlightBox.x, highlightBox.y, highlightBox.w, highlightBox.h);
  }

  return cv.toDataURL('image/webp', 0.86);
}

async function createSampleDemo() {
  const f1 = paintSampleFrame('Workspace Billing', 'Invite a teammate and configure webhook credentials.', { x: 268, y: 286, w: 744, h: 46 });
  const f2 = paintSampleFrame('Workspace Billing', 'Auto-redaction protects secrets at the pixel level.', { x: 268, y: 390, w: 744, h: 46 });
  const f3 = paintSampleFrame('Invite Sent', 'Your teammate now has Billing Admin access.', null, true);

  const isZh = state.lang === 'zh';
  const sampleBundle = {
    format: 'clickdemo-bundle',
    version: 1,
    session: {
      title: isZh ? 'Acme 计费面板 — 交互演示示例' : 'Acme Billing — Interactive Sample',
      siteUrl: 'https://app.acme.dev/settings/billing',
      motion: 'smooth',
      stageStyle: 'framed',
      director: {
        backdrop: { preset: 'aurora', padding: 24, radius: 14, shadow: true, windowChrome: true, windowTitle: 'app.acme.dev/settings/billing' },
        spotlight: { enabled: true, dimOpacity: 0.4 },
        callout: { style: 'floating' },
        intro: { enabled: false },
        outro: { enabled: false },
      },
      viewport: { width: 1280, height: 800 },
      steps: [
        {
          kind: 'input',
          label: isZh ? '输入成员邮箱' : 'Fill in teammate email',
          calloutTitle: isZh ? '隐私像素级自动打码' : 'Pixel-level PII redaction',
          calloutBody: isZh
            ? '邮箱与密钥在本地直接覆写像素，零上传零泄漏。'
            : 'Emails and keys are destructively blurred locally — zero leaks.',
          note: isZh
            ? '箭头滑入 → 切换工字光标悬浮 → 平滑推进放大 → 激活点击，邮箱已像素级模糊。'
            : 'Arrow glides in → switches to I-beam hover → zooms in smoothly → activates caret.',
          x: 420,
          y: 309,
          rect: { left: 268, top: 286, width: 744, height: 46 },
          viewport: { width: 1280, height: 800 },
          scale: 1.5,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'input',
          label: isZh ? '核对生产环境密钥' : 'Verify production webhook key',
          note: isZh
            ? '每步完成操作后平滑拉回 1.0× 全景，再切到下一步聚焦。'
            : 'Smoothly pulls back to 1.0× overview before transitioning to the next focus.',
          x: 520,
          y: 413,
          rect: { left: 268, top: 390, width: 744, height: 46 },
          viewport: { width: 1280, height: 800 },
          scale: 1.55,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'solid', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'submit',
          label: isZh ? '发送工作区邀请' : 'Send workspace invite',
          note: isZh
            ? '箭头 → 悬浮小手 → 推进放大 → 按下点击手势 + 双层涟漪 + 高亮边框。'
            : 'Arrow → open hover hand → push-in zoom → pressed click hand + double ripple.',
          x: 373,
          y: 510,
          rect: { left: 268, top: 486, width: 210, height: 48 },
          viewport: { width: 1280, height: 800 },
          scale: 1.85,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
        {
          kind: 'result',
          label: isZh ? '邀请已发送' : 'Invite sent',
          note: isZh ? '最终结果页以 1.0× 全景展示，无多余鼠标与框选。' : 'Final result pulls cleanly back to 1.0× overview.',
          x: 640,
          y: 400,
          viewport: { width: 1280, height: 800 },
          zoomEnabled: false,
          scale: 1,
          regions: [
            { x: 268 / 1280, y: 286 / 800, w: 744 / 1280, h: 46 / 800, mode: 'blur', source: 'manual' },
            { x: 268 / 1280, y: 390 / 800, w: 744 / 1280, h: 46 / 800, mode: 'pixelate', source: 'manual' },
          ],
          piiTypes: ['email', 'api_key'],
        },
      ],
    },
    frames: { f0: f1, f1: f2, f2: f2, f3: f3 },
  };

  const res = await api.send('IMPORT_BUNDLE', { bundle: sampleBundle });
  if (!res.ok) {
    toast('Could not create sample demo.', 'error');
    return;
  }
  await loadSessionList();
  await selectSession(res.session.id);
  toast(tr('toastSampleLoaded'));
}

el.loadSample?.addEventListener('click', () => createSampleDemo());

/* ------------------------------ other actions ------------------------------ */

el.refresh?.addEventListener('click', loadSessionList);

el.newDemo?.addEventListener('click', async () => {
  const res = await getPlatformAdapter().startNewRecording({ mode: state.recordMode || 'window' });
  if (!res?.ok) {
    const duration = res?.status === 'needs_gesture' ? 5600 : 5200;
    const kind = res?.status === 'unsupported' ? 'error' : 'ok';
    toast(res?.message || 'Could not start recording.', kind, duration);
    return;
  }
  if (res.message) toast(res.message);
});

el.recordModeSelect?.addEventListener('change', async () => {
  const next = ['window', 'region', 'display'].includes(el.recordModeSelect.value)
    ? el.recordModeSelect.value
    : 'window';
  state.recordMode = next;
  await api.send('SET_SETTINGS', { patch: { recordMode: next } });
});

el.deleteBtn?.addEventListener('click', async () => {
  if (!state.session) return;
  const ok = window.confirm(`Delete “${state.session.title}” and its ${state.session.steps.length} frame(s)? This cannot be undone.`);
  if (!ok) return;
  const res = await api.send('DELETE_SESSION', { id: state.session.id });
  if (!res.ok) {
    toast('Delete failed.', 'error');
    return;
  }
  state.session = null;
  state.frames = {};
  state.images.clear();
  state.redactedCache.clear();
  state.undoStack = [];
  state.redoStack = [];
  syncHistoryButtons();
  await loadSessionList();
  if (!state.sessions.length) showEmpty();
  toast(tr('toastDeleted'));
});

el.importBtn?.addEventListener('click', () => el.importInput?.click());

el.importInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const raw = JSON.parse(text);
    const hasFrames = raw?.frames && Object.keys(raw.frames).length > 0;
    const res = hasFrames
      ? await api.send('IMPORT_BUNDLE', { bundle: raw })
      : await api.send('SAVE_SESSION', { session: sanitizeImportedSession(raw) });
    if (!res.ok) throw new Error(res.reason || 'save failed');
    event.target.value = '';
    await loadSessionList();
    await selectSession(res.session.id);
    toast(
      hasFrames
        ? `Project bundle imported (${res.frameCount} frames restored).`
        : 'Session metadata imported. Use Replace frame… or paste images to add screenshots.',
    );
  } catch (error) {
    toast(`Import failed: ${error?.message || error}`, 'error', 5000);
  }
});

// Auto-refresh the demo list when a recording finishes in the host runtime.
getPlatformAdapter().subscribeRecordingComplete((sessionId, meta = {}) => {
  if (meta?.discarded) {
    toast(tr('toastRecordingEmpty'), 'ok', 4200);
    return;
  }
  loadSessionList().then(() => {
    if (sessionId) {
      selectSession(sessionId).catch(() => {});
      if (Number(meta?.stepCount) > 0) {
        const n = Number(meta.stepCount);
        toast(tr('toastRecordingComplete', { n, s: pluralS(n) }), 'ok', 4600);
      }
    }
  }).catch(() => {});
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (!state.dirty) loadSessionList().catch(() => {});
    if (state.session && state.images.size === 0) renderStage().catch(() => {});
  }
});

/* ------------------------- desktop workspace modal ------------------------- */

function fillDesktopConfigForm(cfg, warnings = []) {
  if (!cfg) return;
  if (el.dsWorkspaceDir) el.dsWorkspaceDir.value = cfg.workspaceDir || '';
  if (el.dsCloseTray) el.dsCloseTray.checked = cfg.closeToTray !== false;
  if (el.dsAutostart) el.dsAutostart.checked = Boolean(cfg.autostart);
  if (el.dsShortcut) el.dsShortcut.value = cfg.recordShortcut || 'Alt+Shift+R';
  if (el.dsShortcutWarning) {
    if (Array.isArray(warnings) && warnings.length) {
      el.dsShortcutWarning.hidden = false;
      el.dsShortcutWarning.textContent = tr('shortcutConflictBanner', { list: warnings.join(' · ') });
    } else {
      el.dsShortcutWarning.hidden = true;
      el.dsShortcutWarning.textContent = '';
    }
  }
}

async function openDesktopSettingsModal() {
  if (!el.desktopModal) return;
  const res = await api.send('GET_DESKTOP_CONFIG');
  if (!res?.ok) {
    toast(res?.message || 'Could not load desktop settings.', 'error');
    return;
  }
  fillDesktopConfigForm(res.config, res.shortcutWarnings || []);
  el.desktopModal.hidden = false;
}

function closeDesktopSettingsModal() {
  if (el.desktopModal) el.desktopModal.hidden = true;
}

el.desktopSettingsBtn?.addEventListener('click', () => {
  openDesktopSettingsModal().catch(() => {});
});
el.dsXBtn?.addEventListener('click', closeDesktopSettingsModal);
el.dsCloseBtn?.addEventListener('click', closeDesktopSettingsModal);
el.desktopModal?.addEventListener('click', (event) => {
  if (event.target === el.desktopModal) closeDesktopSettingsModal();
});

el.dsPickDirBtn?.addEventListener('click', async () => {
  const res = await api.send('PICK_WORKSPACE_DIR');
  if (res?.cancelled) return;
  if (!res?.ok) {
    toast(res?.message || 'Could not update workspace directory.', 'error');
    return;
  }
  fillDesktopConfigForm(res.config);
});

el.dsOpenDirBtn?.addEventListener('click', async () => {
  const res = await api.send('OPEN_WORKSPACE_FOLDER');
  if (!res?.ok) toast(res?.message || 'Could not open workspace folder.', 'error');
});

el.dsSaveBtn?.addEventListener('click', async () => {
  const patch = {
    closeToTray: Boolean(el.dsCloseTray?.checked),
    autostart: Boolean(el.dsAutostart?.checked),
    recordShortcut: String(el.dsShortcut?.value || '').trim() || 'Alt+Shift+R',
  };
  const res = await api.send('SET_DESKTOP_CONFIG', { patch });
  if (!res?.ok) {
    toast(res?.message || 'Could not save desktop settings.', 'error', 5000);
    return;
  }
  fillDesktopConfigForm(res.config);
  closeDesktopSettingsModal();
  toast(tr('toastDesktopSaved'));
});

el.dsQuitBtn?.addEventListener('click', async () => {
  await api.send('QUIT_APP');
});

window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});

/* --------------------------------- startup -------------------------------- */

async function boot() {
  const adapter = getPlatformAdapter();
  if (adapter.capabilities?.canRecordDesktop) {
    if (el.newDemo) {
      el.newDemo.classList.add('record-btn');
      el.newDemo.setAttribute('data-i18n', 'btnRecordDesktop');
    }
    if (el.recordModeSelect) el.recordModeSelect.hidden = false;
    if (el.welcomeExtension) el.welcomeExtension.hidden = true;
    if (el.welcomeDesktop) el.welcomeDesktop.hidden = false;
    document.querySelectorAll('[data-record-mode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.getAttribute('data-record-mode') || 'window';
        state.recordMode = mode;
        if (el.recordModeSelect) el.recordModeSelect.value = mode;
        api.send('SET_SETTINGS', { patch: { recordMode: mode } }).catch(() => {});
        const res = await adapter.startNewRecording({ mode });
        if (!res?.ok && res?.message) toast(res.message, 'error', 4200);
      });
    });
  }
  if (adapter.capabilities?.hasLocalWorkspace) {
    if (el.desktopSettingsBtn) el.desktopSettingsBtn.hidden = false;
    if (el.welcomeNote) el.welcomeNote.setAttribute('data-i18n', 'welcomeNoteDesktop');
  }
  adapter.subscribeDesktopEvents?.({
    onWindowHidden() {
      if (state.playing) stopPlayback();
      state.images.clear();
      state.redactedCache.clear();
    },
    async onWorkspaceChanged() {
      state.session = null;
      state.frames = {};
      state.images.clear();
      state.redactedCache.clear();
      state.undoStack = [];
      state.redoStack = [];
      state.dirty = false;
      syncHistoryButtons();
      await loadSessionList();
      toast(tr('toastWorkspaceChanged'));
    },
    onHotkeyToggle() {
      toast(tr('toastHotkeyReady'));
    },
    async onStepOcrUpdated(payload) {
      if (!payload?.sessionId || state.session?.id !== payload.sessionId) return;
      const [sessRes, framesRes] = await Promise.all([
        api.send('GET_SESSION', { id: payload.sessionId }),
        api.send('GET_SESSION_FRAMES', { id: payload.sessionId }),
      ]);
      if (sessRes?.ok && sessRes.session && state.session?.id === payload.sessionId) {
        state.session = sessRes.session;
        if (framesRes?.ok && framesRes.frames) {
          state.frames = framesRes.frames;
        }
        if (payload.stepId) {
          state.images.delete(payload.stepId);
          state.redactedCache.delete(payload.stepId);
        } else {
          state.images.clear();
          state.redactedCache.clear();
        }
        renderTimeline();
        renderInspector();
        if (state.viewMode === 'blog') {
          await blogViewCtrl.render();
        } else {
          await renderStage();
        }
        if (Number(payload.regionCount) > 0) {
          toast(tr('toastOcrUpdated', { n: Number(payload.regionCount) }), 'ok', 3600);
        }
      }
    },
  });

  applyStudioLang(state.lang);
  applyStudioTheme(state.theme);
  const params = new URLSearchParams(location.search);
  if (params.get('welcome') === '1') el.welcome.hidden = false;

  const ping = await api.send('PING');
  if (!ping.ok) {
    toast(tr('popupHintWorkerDown'), 'error', 5000);
  } else {
    if (Array.isArray(ping.shortcutWarnings) && ping.shortcutWarnings.length) {
      toast(tr('toastShortcutConflict', { list: ping.shortcutWarnings.join(' · ') }), 'error', 6500);
    }
    const settingsRes = await api.send('GET_SETTINGS');
    if (settingsRes?.ok && settingsRes.settings?.lang) {
      applyStudioLang(settingsRes.settings.lang);
    }
    if (settingsRes?.ok && settingsRes.settings?.theme) {
      applyStudioTheme(settingsRes.settings.theme);
    }
    if (settingsRes?.ok && ['window', 'region', 'display'].includes(settingsRes.settings?.recordMode)) {
      state.recordMode = settingsRes.settings.recordMode;
      if (el.recordModeSelect) el.recordModeSelect.value = state.recordMode;
    }
  }

  await loadSessionList();
  updateTransport();
}

boot().catch((error) => {
  toast(`Studio failed to start: ${error?.message || error}`, 'error', 8000);
});
