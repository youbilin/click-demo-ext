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
  guessTitle,
  moveStep,
  removeRegion,
  removeStep,
  updateStep,
} from '../core/model.js';
import { buildTimeline, computeCamera, DEFAULT_MOTION, EASINGS, lerpCamera, sceneAtTime, suggestScale } from '../core/motion-engine.js';
import { redactText, redactionCoverage } from '../core/pii-redactor.js';
import { applyRedactions } from '../core/pii-redactor.js';
import { exportInteractiveHtml, exportSessionJson, estimateExportSize } from '../core/html-exporter.js';
import { renderMp4, drawTimelineFrame } from '../core/mp4-muxer.js';
import { GifEncoder } from '../core/gif-encoder.js';
import { sanitizeImportedSession } from '../core/storage.js';

/* ------------------------------- element map ------------------------------ */

const $ = (id) => document.getElementById(id);

const el = {
  welcome: $('welcome'),
  sessionList: $('session-list'),
  emptyState: $('empty-state'),
  editor: $('editor'),
  title: $('demo-title'),
  meta: $('demo-meta'),
  storagePill: $('storage-pill'),
  refresh: $('refresh-btn'),
  newDemo: $('new-demo-btn'),
  importBtn: $('import-btn'),
  importInput: $('import-input'),
  deleteBtn: $('delete-btn'),
  exportHtml: $('export-html-btn'),
  exportMore: $('export-more-btn'),
  exportMenu: $('export-menu'),
  exportTheme: $('export-theme'),
  exportAutoplay: $('export-autoplay'),
  exportLabels: $('export-labels'),
  exportVerify: $('export-verify'),
  stage: $('stage'),
  canvas: $('stage-canvas'),
  stageEmpty: $('stage-empty'),
  hotspot: $('hotspot'),
  cursor: $('stage-cursor'),
  regionLayer: $('region-layer'),
  drawPreview: $('draw-preview'),
  drawHint: $('draw-hint'),
  captionBadge: document.querySelector('.caption-badge'),
  captionText: $('caption-text'),
  play: $('play-btn'),
  prev: $('prev-btn'),
  next: $('next-btn'),
  counter: $('step-counter'),
  scrubFill: $('scrub-fill'),
  duration: $('duration'),
  timeline: $('timeline'),
  addBlur: $('add-blur-btn'),
  zoomIn: $('zoom-in-btn'),
  zoomOut: $('zoom-out-btn'),
  stepLabel: $('step-label'),
  stepNote: $('step-note'),
  stepScale: $('step-scale'),
  stepDuration: $('step-duration'),
  regen: $('regen-btn'),
  resetRedaction: $('reset-redaction-btn'),
  regionCount: $('region-count'),
  regionList: $('region-list'),
  toast: $('toast'),
  progress: $('progress'),
  progressLabel: $('progress-label'),
  progressFill: $('progress-fill'),
  progressCancel: $('progress-cancel'),
};

/* --------------------------------- state ---------------------------------- */

const state = {
  sessions: [],
  session: null,
  frames: {},
  images: new Map(), // stepId -> HTMLImageElement
  redactedCache: new Map(), // stepId -> {key, canvas}
  index: 0,
  playing: false,
  playTimer: 0,
  animHandle: 0,
  drawing: null, // {mode, startX, startY, x, y}
  drawMode: 'pixelate',
  cancelExport: false,
  dirty: false,
};

/* -------------------------------- messaging -------------------------------- */

const api = {
  async send(type, extra = {}) {
    try {
      const res = await chrome.runtime.sendMessage({ type, ...extra });
      if (!res) return { ok: false, reason: 'empty_response' };
      return res;
    } catch (error) {
      return { ok: false, reason: 'worker_unreachable', message: String(error?.message || error) };
    }
  },
};

/* --------------------------------- helpers -------------------------------- */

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

function download(filename, blobOrText, mime = 'text/plain') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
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
  if (usage.ok && el.storagePill) {
    const demoCount = usage.usage.sessions;
    const mb = (usage.usage.bytes / (1024 * 1024)).toFixed(1);
    el.storagePill.textContent = `${demoCount} demo${demoCount === 1 ? '' : 's'} · ${mb} MB`;
  }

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
    const bits = [`${item.stepCount} step${item.stepCount === 1 ? '' : 's'}`];
    if (item.regionCount) bits.push(`${item.regionCount} redactions`);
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
  state.index = 0;
  state.dirty = false;

  el.welcome.hidden = true;
  el.editor.hidden = false;
  renderSessionList();
  renderEditor();
  await renderStage();
  renderTimeline();
  renderInspector();
  playTimelineReset();
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.session) renderStage().catch(() => {});
  }, 120);
});

async function persistSession() {
  if (!state.session) return;
  const res = await api.send('SAVE_SESSION', { session: state.session });
  if (!res.ok) {
    toast('Could not save. Storage may be full.', 'error');
    return;
  }
  state.session = res.session;
  state.dirty = false;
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
    `${s.steps.length} step${s.steps.length === 1 ? '' : 's'}`,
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
  state.dirty = true;
});

el.title?.addEventListener('blur', () => persistSession());

/* -------------------------------- stage draw ------------------------------- */

let stageCtx = null;

/** Keeps the stage inside the first screen so the timeline stays visible. */
const STAGE_MAX_HEIGHT_RATIO = 0.58;
const STAGE_MIN_HEIGHT = 200;

function syncCanvasSize() {
  const step = currentStep();
  const frame = frameSize(step);
  const aspect = frame.height ? frame.width / frame.height : 1.6;

  // A 1280x800 recording is 1.6:1; at full panel width that is taller than the
  // viewport and pushes the step list below the fold. Cap the height and derive the
  // width from the aspect ratio instead of letting `width: 100%` decide.
  const available = Math.max(320, el.stage.parentElement?.clientWidth || el.stage.clientWidth || 900);
  const maxHeight = Math.max(STAGE_MIN_HEIGHT, window.innerHeight * STAGE_MAX_HEIGHT_RATIO);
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

  const camera = computeCamera(step.nx, step.ny, step.scale ?? DEFAULT_MOTION.defaultScale);
  drawStage(step, camera);

  placeMarkers(step, camera);
  renderRegionBoxes(step, camera);

  el.captionBadge.textContent = String(state.index + 1);
  el.captionText.textContent = redactText(step.label || `Step ${state.index + 1}`);
}

function drawStage(step, camera) {
  if (!stageCtx) return;
  const { width, height } = el.canvas;
  stageCtx.save();
  stageCtx.clearRect(0, 0, width, height);
  stageCtx.fillStyle = '#0f172a';
  stageCtx.fillRect(0, 0, width, height);

  const canvas = state.redactedCache.get(step.id)?.canvas;
  const img = state.images.get(step.id);

  stageCtx.translate(camera.tx * width, camera.ty * height);
  stageCtx.scale(camera.scale, camera.scale);
  if (canvas) stageCtx.drawImage(canvas, 0, 0, width, height);
  else if (img) stageCtx.drawImage(img, 0, 0, width, height);
  stageCtx.restore();
}

function placeMarkers(step, camera) {
  const x = (camera.tx + camera.scale * step.nx) * 100;
  const y = (camera.ty + camera.scale * step.ny) * 100;
  el.hotspot.style.left = `${x}%`;
  el.hotspot.style.top = `${y}%`;
  el.cursor.style.left = `${x}%`;
  el.cursor.style.top = `${y}%`;
}

function renderRegionBoxes(step, camera) {
  el.regionLayer.innerHTML = '';
  const boxes = (step.regions || []).map((region, index) => {
    const box = document.createElement('div');
    box.className = 'region-box';
    box.dataset.mode = region.mode;
    box.dataset.label = region.mode === 'blur' ? 'blur' : region.mode === 'solid' ? 'solid' : 'pixelate';
    box.style.left = `${(camera.tx + camera.scale * region.x) * 100}%`;
    box.style.top = `${(camera.ty + camera.scale * region.y) * 100}%`;
    box.style.width = `${region.w * camera.scale * 100}%`;
    box.style.height = `${region.h * camera.scale * 100}%`;
    box.title = `${region.source === 'auto' ? 'Auto-detected' : 'Manual'} ${region.mode} — click to remove`;
    box.addEventListener('click', async (event) => {
      event.stopPropagation();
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
  const { session } = removeRegion(state.session, step.id, index);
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
  const { session } = addRegion(state.session, step.id, region);
  state.session = session;
  state.dirty = true;
  state.redactedCache.delete(step.id);
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
}

function beginDraw(mode) {
  if (!currentStep()) {
    toast('Record or select a step first.', 'error');
    return;
  }
  state.drawMode = mode;
  el.stage.style.cursor = 'crosshair';
  el.drawHint.hidden = false;
  el.drawHint.textContent = `Drag over private content to add a ${mode} region · Esc cancels`;
}

el.addBlur?.addEventListener('click', () => beginDraw('pixelate'));
el.zoomIn?.addEventListener('click', () => nudgeZoom(0.12));
el.zoomOut?.addEventListener('click', () => nudgeZoom(-0.12));

async function nudgeZoom(delta) {
  const step = currentStep();
  if (!step) return;
  const next = clamp((step.scale ?? 1.55) + delta, 1, 2.6);
  const { session } = updateStep(state.session, step.id, { scale: next });
  state.session = session;
  state.dirty = true;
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
  return computeCamera(step.nx, step.ny, step.scale ?? DEFAULT_MOTION.defaultScale);
}

el.stage?.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  if (state.drawing) return;
  // Clicking an existing region box removes it — that path is handled by the box's
  // own listener, so a drag must not start from it.
  if (event.target.closest?.('.region-box')) return;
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
  el.drawHint.hidden = true;
  el.stage.style.cursor = 'crosshair';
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

  await addRegionToCurrent({ x, y, w, h, mode: state.drawMode, source: 'manual' });
  toast(`Added a ${state.drawMode} region — baked into the pixels of the export.`);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.drawing) {
    state.drawing = null;
    el.drawPreview.hidden = true;
    el.drawHint.hidden = true;
  }
});

/* -------------------------------- timeline UI ------------------------------ */

function renderTimeline() {
  if (!el.timeline || !state.session) return;
  el.timeline.innerHTML = '';
  state.session.steps.forEach((step, index) => {
    const li = document.createElement('li');
    li.className = 'step-item';
    li.setAttribute('aria-current', index === state.index ? 'true' : 'false');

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
    const bits = [`${Math.round(step.durationMs)} ms`];
    if (step.piiTypes?.length) bits.push(step.piiTypes.join(', '));
    if (step.regions?.length) bits.push(`${step.regions.length} region${step.regions.length === 1 ? '' : 's'}`);
    if (step.frameId) bits.push('frame ✓');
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
  const { session } = moveStep(state.session, stepId, direction);
  state.session = session;
  state.dirty = true;
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

async function dropStep(stepId) {
  const { session } = removeStep(state.session, stepId);
  state.session = session;
  state.index = Math.min(state.index, Math.max(0, session.steps.length - 1));
  state.frames = Object.fromEntries(Object.entries(state.frames).filter(([key]) => key !== stepId));
  state.images.delete(stepId);
  state.redactedCache.delete(stepId);
  state.dirty = true;
  await persistSession();
  renderTimeline();
  renderInspector();
  await renderStage();
}

/* -------------------------------- inspector -------------------------------- */

function renderInspector() {
  const step = currentStep();
  const disabled = !step;
  for (const node of [el.stepLabel, el.stepNote, el.stepScale, el.stepDuration, el.regen, el.resetRedaction]) {
    if (node) node.disabled = disabled;
  }
  if (!step) {
    el.regionList.innerHTML = '';
    el.regionCount.textContent = '';
    return;
  }
  el.stepLabel.value = step.label || '';
  el.stepNote.value = step.note || '';
  el.stepScale.value = String(step.scale ?? DEFAULT_MOTION.defaultScale);
  el.stepDuration.value = String(Math.round(step.durationMs ?? 900));

  el.regionCount.textContent = step.regions?.length ? `(${step.regions.length})` : '';
  el.regionList.innerHTML = '';
  (step.regions || []).forEach((region, index) => {
    const li = document.createElement('li');
    li.className = 'region-row';

    const mode = document.createElement('span');
    mode.className = 'tag-mode';
    mode.dataset.mode = region.mode;
    mode.textContent = region.mode;

    const coords = document.createElement('span');
    coords.className = 'coords';
    coords.textContent = `${Math.round(region.x * 100)},${Math.round(region.y * 100)} · ${Math.round(region.w * 100)}×${Math.round(region.h * 100)}`;

    const src = document.createElement('span');
    src.className = 'coords';
    src.textContent = region.source === 'auto' ? 'auto' : 'manual';

    const spacer = document.createElement('span');
    spacer.className = 'spacer';

    const del = miniButton('✕', 'Remove region', () => dropRegion(index));

    li.append(mode, coords, src, spacer, del);
    el.regionList.appendChild(li);
  });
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

el.stepLabel?.addEventListener('input', () => patchStep({ label: el.stepLabel.value }));
el.stepLabel?.addEventListener('blur', () => persistSession());
el.stepNote?.addEventListener('input', () => patchStep({ note: el.stepNote.value }));
el.stepNote?.addEventListener('blur', () => persistSession());
el.stepScale?.addEventListener('input', () => patchStep({ scale: Number(el.stepScale.value) }));
el.stepScale?.addEventListener('change', () => persistSession());
el.stepDuration?.addEventListener('change', () => patchStep({ durationMs: Number(el.stepDuration.value) }));
el.stepDuration?.addEventListener('blur', () => persistSession());

el.resetRedaction?.addEventListener('click', async () => {
  const step = currentStep();
  if (!step || !step.regions?.length) return;
  step.regions = [];
  state.redactedCache.delete(step.id);
  state.dirty = true;
  await persistSession();
  await renderStage();
  renderInspector();
  renderTimeline();
  toast('All redaction regions cleared for this step.');
});

el.regen?.addEventListener('click', async () => {
  toast('Re-capture needs the original page: record the flow again to refresh frames.', 'error', 4200);
});

/* -------------------------------- playback -------------------------------- */

function sceneFor(index) {
  const step = state.session?.steps?.[index];
  if (!step) return null;
  const camera = computeCamera(step.nx, step.ny, step.scale ?? DEFAULT_MOTION.defaultScale);
  return { step, camera };
}

async function goTo(index) {
  if (!state.session?.steps?.length) return;
  const next = clamp(index, 0, state.session.steps.length - 1);
  if (next === state.index) return;
  const from = sceneFor(state.index);
  state.index = next;
  const to = sceneFor(next);
  renderTimeline();
  renderInspector();

  const step = currentStep();
  await redactedCanvasFor(step);
  await syncCanvasSize();

  cancelAnimationFrame(state.animHandle);
  const start = performance.now();
  const duration = 620;
  const tick = (now) => {
    const t = clamp((now - start) / duration, 0, 1);
    const eased = (() => {
      const [p1x, p1y, p2x, p2y] = EASINGS.smooth;
      const bez = (u, a, b) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
      let u = t;
      for (let i = 0; i < 6; i += 1) {
        const err = bez(u, p1x, p2x) - t;
        if (Math.abs(err) < 0.001) break;
        const d = 3 * p1x * (1 - u) ** 2 + 6 * (p2x - p1x) * u * (1 - u) + 3 * (1 - p2x) * u * u;
        if (Math.abs(d) < 1e-6) break;
        u -= err / d;
      }
      return bez(u, p1y, p2y);
    })();

    const cam = from
      ? lerpCamera(from.camera, to.camera, eased)
      : to.camera;
    drawStage(step, cam);
    placeMarkers(step, cam);
    renderRegionBoxes(step, cam);
    if (t < 1) state.animHandle = requestAnimationFrame(tick);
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
  el.play.textContent = state.playing ? 'Pause' : 'Play';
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

function startPlayback() {
  if (!state.session?.steps?.length) return;
  state.playing = true;
  el.play.textContent = 'Pause';
  if (state.index >= state.session.steps.length - 1) goTo(0);

  const tick = async () => {
    if (!state.playing) return;
    const step = currentStep();
    if (!step) return;
    const timeline = buildTimeline({ ...state.session, steps: [step] });
    const scene = timeline.scenes[0];
    const wait = (scene?.durationMs || 900) + (scene?.holdMs || 1400);
    state.playTimer = setTimeout(async () => {
      if (!state.playing) return;
      if (state.index + 1 < state.session.steps.length) {
        await goTo(state.index + 1);
        tick();
      } else {
        stopPlayback();
      }
    }, wait);
  };
  tick();
}

function stopPlayback() {
  state.playing = false;
  clearTimeout(state.playTimer);
  if (el.play) el.play.textContent = 'Play';
}

el.play?.addEventListener('click', () => {
  if (state.playing) stopPlayback();
  else startPlayback();
});
el.prev?.addEventListener('click', () => goTo(state.index - 1));
el.next?.addEventListener('click', () => goTo(state.index + 1));

document.addEventListener('keydown', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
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
    beginDraw('pixelate');
  }
});

/* --------------------------------- export --------------------------------- */

function exportOptions() {
  return {
    mode: 'full',
    theme: el.exportTheme?.value || 'auto',
    autoplay: Boolean(el.exportAutoplay?.checked),
    showLabels: el.exportLabels?.checked !== false,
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
  showProgress('Baking redactions into the pixels…');
  try {
    const { frames, stats } = await buildExportFrames(state.session, { verify: el.exportVerify?.checked !== false });
    setProgress(0.6, 'Packaging single-file HTML…');

    const options = exportOptions();
    options.mode = mode;
    options.frames = frames;
    const html = exportInteractiveHtml(state.session, options);
    const size = estimateExportSize(html);
    const name = `${slugify(state.session.title)}${mode === 'embed' ? '-embed' : ''}.html`;
    download(name, html, 'text/html');

    const rewritten = stats.reduce((sum, s) => sum + (s.report?.changed || 0), 0);
    const covered = stats.reduce((sum, s) => sum + (s.report?.total || 0), 0);
    const pct = covered ? Math.round((rewritten / covered) * 100) : 0;
    setProgress(1, 'Done');
    toast(
      `Exported ${name} — ${size.kb} KB, ${stats.length} frames, 0 external requests` +
        (covered ? ` · ${pct}% of redacted pixels rewritten` : ''),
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
  showProgress('Rendering GIF…');
  state.cancelExport = false;
  try {
    const { frames } = await buildExportFrames(state.session, { verify: false });
    const images = {};
    for (const [stepId, url] of Object.entries(frames)) images[stepId] = await loadImage(url);

    const session = state.session;
    const timeline = buildTimeline(session);
    if (!timeline.scenes.length) throw new Error('nothing to render');
    const sceneImages = buildSceneImages(session, images);

    const gifW = 640;
    const gifH = Math.max(2, Math.round(gifW * ((session.viewport?.height || 800) / (session.viewport?.width || 1280))));

    const canvas = document.createElement('canvas');
    canvas.width = gifW;
    canvas.height = gifH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const fps = 12;
    const maxFrames = 140;
    const totalFrames = Math.min(maxFrames, Math.max(2, Math.round((timeline.totalMs / 1000) * fps)));
    // GIF delays are in centiseconds and must be uniform, otherwise the animation
    // plays at the wrong speed. Round once, then hand the same value to every frame.
    const frameDelayMs = Math.max(20, Math.round(timeline.totalMs / totalFrames));

    const encoder = new GifEncoder(gifW, gifH, { delayMs: frameDelayMs });
    for (let f = 0; f < totalFrames; f += 1) {
      if (state.cancelExport) throw new Error('cancelled');
      const tMs = Math.min((f / totalFrames) * timeline.totalMs, timeline.totalMs - 1);
      drawTimelineFrame(ctx, timeline, sceneImages, tMs, gifW, gifH);
      const data = ctx.getImageData(0, 0, gifW, gifH);
      encoder.addFrame(data.data, frameDelayMs);
      setProgress((f / totalFrames) * 0.92, `Rendering GIF frame ${f + 1} / ${totalFrames}…`);
      if (f % 3 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }

    setProgress(0.96, 'Writing GIF…');
    const bytes = encoder.finish();
    download(`${slugify(state.session.title)}.gif`, new Blob([bytes], { type: 'image/gif' }));
    setProgress(1, 'Done');
    const seconds = (totalFrames * frameDelayMs) / 1000;
    toast(
      `Exported GIF — ${Math.round(bytes.length / 1024)} KB, ${totalFrames} frames, ${seconds.toFixed(1)}s, no watermark.`,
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
  showProgress('Encoding MP4…');
  state.cancelExport = false;
  try {
    const { frames } = await buildExportFrames(state.session, { verify: false });
    const images = {};
    for (const [stepId, url] of Object.entries(frames)) images[stepId] = await loadImage(url);

    const session = state.session;
    const timeline = buildTimeline(session);
    const sceneImages = buildSceneImages(session, images);

    const srcW = session.viewport?.width || 1280;
    const srcH = session.viewport?.height || 800;
    const width = Math.min(1600, srcW);
    const evenW = width - (width % 2);
    const evenH = Math.max(2, Math.round((srcH / srcW) * evenW)) & ~1;

    const bytes = await renderMp4(timeline, {
      width: evenW,
      height: evenH,
      fps: 30,
      frames: sceneImages,
      shouldCancel: () => state.cancelExport,
      onProgress: (p) => setProgress(p, `Encoding MP4… ${Math.round(p * 100)}%`),
    });

    download(`${slugify(state.session.title)}.mp4`, new Blob([bytes], { type: 'video/mp4' }));
    setProgress(1, 'Done');
    toast(`Exported MP4 — ${(bytes.length / (1024 * 1024)).toFixed(1)} MB, watermark-free.`, 'ok', 4600);
  } catch (error) {
    toast(`MP4 export failed: ${error?.message || error}`, 'error', 6000);
  } finally {
    hideProgress();
  }
}

function exportJson() {
  if (!state.session) return;
  download(`${slugify(state.session.title)}.json`, exportSessionJson(state.session), 'application/json');
  toast('Session JSON exported (text already redacted).');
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

el.exportMenu?.addEventListener('click', (event) => {
  const target = event.target.closest('[data-export]');
  if (!target) return;
  el.exportMenu.hidden = true;
  el.exportMore.setAttribute('aria-expanded', 'false');
  const kind = target.dataset.export;
  if (kind === 'html-embed') exportHtml({ mode: 'embed' });
  else if (kind === 'gif') exportGif();
  else if (kind === 'mp4') exportMp4();
  else if (kind === 'json') exportJson();
});

el.progressCancel?.addEventListener('click', () => {
  state.cancelExport = true;
  hideProgress();
});

/* ------------------------------ other actions ------------------------------ */

el.refresh?.addEventListener('click', loadSessionList);

el.newDemo?.addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs.find((t) => t.url && !t.url.startsWith('chrome-extension://'));
  if (!tab) {
    toast('Open the site you want to record in another tab first.', 'error');
    return;
  }
  const res = await api.send('START_RECORDING', { tabId: tab.id });
  if (!res.ok) {
    toast('Could not start recording on that tab.', 'error');
    return;
  }
  toast('Recording started. Click through the flow, then press Alt+Shift+R to stop.');
  if (tab.windowId) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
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
  await loadSessionList();
  if (!state.sessions.length) showEmpty();
  toast('Demo deleted.');
});

el.importBtn?.addEventListener('click', () => el.importInput?.click());

el.importInput?.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const raw = JSON.parse(text);
    const session = sanitizeImportedSession(raw);
    const res = await api.send('SAVE_SESSION', { session });
    if (!res.ok) throw new Error(res.reason || 'save failed');
    event.target.value = '';
    await loadSessionList();
    await selectSession(res.session.id);
    toast('Session imported. Frames are not included in JSON exports — re-record to add screenshots.');
  } catch (error) {
    toast(`Import failed: ${error?.message || error}`, 'error', 5000);
  }
});

window.addEventListener('beforeunload', (event) => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});

/* --------------------------------- startup -------------------------------- */

async function boot() {
  const params = new URLSearchParams(location.search);
  if (params.get('welcome') === '1') el.welcome.hidden = false;

  const ping = await api.send('PING');
  if (!ping.ok) {
    toast('Extension background worker is asleep — retrying on first action.', 'error', 5000);
  }

  await loadSessionList();
  updateTransport();
}

boot().catch((error) => {
  toast(`Studio failed to start: ${error?.message || error}`, 'error', 8000);
});
