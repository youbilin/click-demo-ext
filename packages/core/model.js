/**
 * ClickDemo data model.
 *
 * Pure, dependency-free helpers shared by the MV3 service worker, the injected
 * content recorder, the Studio UI and the Node.js test-suite.
 *
 * Coordinate policy (see ROADMAP §4.2): every click position is stored twice —
 * raw CSS pixels for editing and a normalized 0..1 fraction for rendering.
 * The normalized value is the single source of truth for the exported player so
 * High-DPI screens and window resizes can never shift a hotspot.
 */

export const SESSION_SCHEMA_VERSION = 3;

/** Hard cap that keeps exported single-file HTML inside a sane size budget. */
export const MAX_STEPS = 40;
export const WORKFLOW_PRESET_IDS = ['product', 'tutorial', 'article'];

export function projectKey(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
}

/**
 * Small, collision-safe id. Uses crypto.randomUUID when available (browser +
 * Node 19+), otherwise falls back to a time/random mix.
 */
export function createId(prefix = 'id') {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `${prefix}_${cryptoObj.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function clamp(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.min(max, Math.max(min, num));
}

export function round(value, digits = 5) {
  const factor = 10 ** digits;
  return Math.round(Number(value) * factor) / factor;
}

/** Raw CSS pixel point -> normalized 0..1 point. */
export function normalizePoint(x, y, viewport) {
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  return {
    x: round(clamp(Number(x) / width, 0, 1)),
    y: round(clamp(Number(y) / height, 0, 1)),
  };
}

/** Normalized 0..1 point -> raw CSS pixel point for a given viewport. */
export function denormalizePoint(nx, ny, viewport) {
  const width = Math.max(1, Number(viewport?.width) || 1);
  const height = Math.max(1, Number(viewport?.height) || 1);
  return {
    x: round(clamp(Number(nx), 0, 1) * width, 3),
    y: round(clamp(Number(ny), 0, 1) * height, 3),
  };
}

/**
 * A redaction region is stored as normalized fractions of the frame so it keeps
 * matching the screenshot at any render size.
 */
export const REGION_MODES = ['pixelate', 'blur', 'solid'];
export const ANNOTATION_TYPES = ['rect', 'arrow', 'badge', 'highlight', 'text'];
export const CAPTURE_MODES = ['window', 'region', 'display'];
export const OCR_STATUSES = ['pending', 'done', 'failed', 'skipped'];

export function isFrameAwaitingReview(step) {
  return step?.ocrStatus === 'pending' || step?.ocrStatus === 'failed';
}

const SAFE_HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Normalizes a non-destructive canvas annotation (rect, arrow, badge, highlight)
 * into a schema-safe object with normalized 0..1 coordinates.
 */
export function normalizeAnnotation(ann) {
  const type = ANNOTATION_TYPES.includes(ann?.type) ? ann.type : 'rect';
  const color = typeof ann?.color === 'string' && SAFE_HEX_COLOR_RE.test(ann.color.trim())
    ? ann.color.trim().toLowerCase()
    : '#ef4444';
  const base = {
    id: typeof ann?.id === 'string' && ann.id ? ann.id.slice(0, 64) : createId('ann'),
    type,
    color,
    strokeWidth: round(clamp(ann?.strokeWidth ?? 3, 1, 12), 2),
    label: typeof ann?.label === 'string' ? ann.label.slice(0, 120) : '',
  };
  if (type === 'arrow') {
    return {
      ...base,
      x1: round(clamp(ann?.x1 ?? 0.25, 0, 1)),
      y1: round(clamp(ann?.y1 ?? 0.25, 0, 1)),
      x2: round(clamp(ann?.x2 ?? 0.5, 0, 1)),
      y2: round(clamp(ann?.y2 ?? 0.5, 0, 1)),
    };
  }
  if (type === 'badge') {
    return {
      ...base,
      x: round(clamp(ann?.x ?? 0.5, 0, 1)),
      y: round(clamp(ann?.y ?? 0.5, 0, 1)),
      number: Math.round(clamp(ann?.number ?? 1, 1, 99)),
    };
  }
  if (type === 'text') {
    const label = typeof ann?.label === 'string' && ann.label.trim() ? ann.label.trim().slice(0, 120) : 'Note';
    return {
      ...base,
      label,
      x: round(clamp(ann?.x ?? 0.5, 0, 1)),
      y: round(clamp(ann?.y ?? 0.5, 0, 1)),
    };
  }
  const x = clamp(ann?.x ?? 0, 0, 1);
  const y = clamp(ann?.y ?? 0, 0, 1);
  const w = clamp(ann?.w ?? 0.1, 0.002, Math.max(0.002, 1 - x));
  const h = clamp(ann?.h ?? 0.1, 0.002, Math.max(0.002, 1 - y));
  return {
    ...base,
    x: round(x),
    y: round(y),
    w: round(w),
    h: round(h),
  };
}

/** Normalizes Windows/desktop UIA metadata, returning null if empty. */
export function normalizeDesktopMeta(desktop) {
  if (!desktop || typeof desktop !== 'object') return null;
  const appName = typeof desktop.appName === 'string' ? desktop.appName.trim().slice(0, 120) : '';
  const windowTitle = typeof desktop.windowTitle === 'string' ? desktop.windowTitle.trim().slice(0, 240) : '';
  const controlName = typeof desktop.controlName === 'string' ? desktop.controlName.trim().slice(0, 240) : '';
  const controlType = typeof desktop.controlType === 'string' ? desktop.controlType.trim().slice(0, 120) : '';
  const captureMode = CAPTURE_MODES.includes(desktop.captureMode) ? desktop.captureMode : '';
  if (!appName && !windowTitle && !controlName && !controlType && !captureMode) return null;
  return { appName, windowTitle, controlName, controlType, captureMode };
}

/** Normalizes shortcut/keystroke metadata for tutorial keystroke HUD bubbles. */
export function normalizeKeystroke(keystroke) {
  if (!keystroke || typeof keystroke !== 'object') return null;
  const keys = (Array.isArray(keystroke.keys) ? keystroke.keys : [])
    .filter((k) => typeof k === 'string' && k.trim())
    .slice(0, 6)
    .map((k) => k.trim().slice(0, 24));
  const display = typeof keystroke.display === 'string' && keystroke.display.trim()
    ? keystroke.display.trim().slice(0, 64)
    : keys.join(' + ');
  if (!keys.length && !display) return null;
  return { keys, display };
}

export function normalizeRegion(region) {
  const x = clamp(region?.x, 0, 1);
  const y = clamp(region?.y, 0, 1);
  const w = clamp(region?.w, 0.001, Math.max(0.001, 1 - x));
  const h = clamp(region?.h, 0.001, Math.max(0.001, 1 - y));
  const mode = REGION_MODES.includes(region?.mode) ? region.mode : 'pixelate';
  return {
    x: round(x),
    y: round(y),
    w: round(w),
    h: round(h),
    mode,
    source: region?.source === 'manual' ? 'manual' : 'auto',
    baked: Boolean(region?.baked),
    piiTypes: Array.isArray(region?.piiTypes) ? region.piiTypes.slice(0, 8) : [],
  };
}

/** Convert a normalized region to a pixel rect inside a frame of w x h. */
export function regionToRect(region, width, height) {
  const r = normalizeRegion(region);
  const left = Math.floor(r.x * width);
  const top = Math.floor(r.y * height);
  const right = Math.ceil((r.x + r.w) * width);
  const bottom = Math.ceil((r.y + r.h) * height);
  return {
    left: clamp(left, 0, Math.max(0, width - 1)),
    top: clamp(top, 0, Math.max(0, height - 1)),
    width: clamp(right - left, 1, width),
    height: clamp(bottom - top, 1, height),
  };
}

/**
 * Builds a step record from a raw recorder payload.
 */
function normalizeTargetRect(nRect, rawRect, viewport) {
  if (nRect && typeof nRect === 'object' && Number(nRect.w) > 0 && Number(nRect.h) > 0) {
    const x = clamp(nRect.x, 0, 1);
    const y = clamp(nRect.y, 0, 1);
    return {
      x: round(x),
      y: round(y),
      w: round(clamp(nRect.w, 0.002, Math.max(0.002, 1 - x))),
      h: round(clamp(nRect.h, 0.002, Math.max(0.002, 1 - y))),
    };
  }
  if (!rawRect || typeof rawRect !== 'object') return null;
  const vw = Math.max(1, Number(viewport?.width) || 1280);
  const vh = Math.max(1, Number(viewport?.height) || 800);
  const rw = Number(rawRect.width) || 0;
  const rh = Number(rawRect.height) || 0;
  if (rw < 2 || rh < 2) return null;
  const left = clamp(Number(rawRect.left) || 0, 0, vw);
  const top = clamp(Number(rawRect.top) || 0, 0, vh);
  const right = clamp((Number(rawRect.left) || 0) + rw, left, vw);
  const bottom = clamp((Number(rawRect.top) || 0) + rh, top, vh);
  const w = (right - left) / vw;
  const h = (bottom - top) / vh;
  if (w < 0.002 || h < 0.002) return null;
  return { x: round(left / vw), y: round(top / vh), w: round(w), h: round(h) };
}

export function normalizeStepAudio(audio) {
  if (!audio || typeof audio !== 'object') return null;
  if (typeof audio.dataUrl !== 'string' || !audio.dataUrl.startsWith('data:audio/')) return null;
  return {
    dataUrl: audio.dataUrl,
    durationMs: clamp(Math.round(Number(audio.durationMs) || 0), 0, 60000),
    mimeType: typeof audio.mimeType === 'string' && audio.mimeType.trim() ? audio.mimeType.trim().slice(0, 64) : 'audio/webm',
  };
}

export function createStep(input = {}) {
  const id = input.id || createId('step');
  const viewport = {
    width: Math.max(1, Math.round(Number(input.viewport?.width) || 1280)),
    height: Math.max(1, Math.round(Number(input.viewport?.height) || 800)),
  };
  const point =
    Number.isFinite(input.nx) && Number.isFinite(input.ny)
      ? { x: round(clamp(input.nx, 0, 1)), y: round(clamp(input.ny, 0, 1)) }
      : normalizePoint(input.x ?? viewport.width / 2, input.y ?? viewport.height / 2, viewport);

  const kind = typeof input.kind === 'string' && input.kind ? input.kind.slice(0, 32) : 'click';
  const rect = input.rect && typeof input.rect === 'object' ? normalizeRectInput(input.rect) : null;
  const zoomEnabled = input.zoomEnabled === false || kind === 'result' ? false : true;
  const rawScale = input.scale ?? (zoomEnabled ? 1.55 : 1);

  return {
    id,
    originId: projectKey(input.originId) || projectKey(id) || createId('step'),
    source: input.source === 'desktop' || input.source === 'browser' ? input.source
      : input.desktop ? 'desktop' : input.pageUrl ? 'browser' : null,
    kind,
    label: typeof input.label === 'string' ? input.label.slice(0, 240) : '',
    note: typeof input.note === 'string' ? input.note.slice(0, 600) : '',
    calloutTitle: typeof input.calloutTitle === 'string' ? input.calloutTitle.slice(0, 120) : '',
    calloutBody: typeof input.calloutBody === 'string' ? input.calloutBody.slice(0, 360) : '',
    spotlight: input.spotlight !== false,
    highlightEnabled: input.highlightEnabled !== false,
    selector: typeof input.selector === 'string' ? input.selector.slice(0, 400) : '',
    pageUrl: typeof input.pageUrl === 'string' ? input.pageUrl.slice(0, 500) : '',
    nx: point.x,
    ny: point.y,
    x: round(input.x ?? point.x * viewport.width, 2),
    y: round(input.y ?? point.y * viewport.height, 2),
    viewport,
    devicePixelRatio: clamp(input.devicePixelRatio ?? 1, 0.5, 4),
    rect,
    nRect: normalizeTargetRect(input.nRect, rect, viewport),
    scroll: {
      x: Math.max(0, Number(input.scroll?.x) || 0),
      y: Math.max(0, Number(input.scroll?.y) || 0),
    },
    zoomEnabled,
    scale: clamp(rawScale, 1, 2.6),
    timestamp: Number(input.timestamp) || Date.now(),
    durationMs: clamp(input.durationMs ?? 900, 200, 6000),
    holdMs: Number.isFinite(Number(input.holdMs)) && Number(input.holdMs) > 0 ? clamp(input.holdMs, 400, 12000) : null,
    frameId: input.frameId || null,
    captureStatus: ['ready', 'missing', 'disabled'].includes(input.captureStatus) ? input.captureStatus : (input.frameId ? 'ready' : null),
    captureError: typeof input.captureError === 'string' ? input.captureError.slice(0, 240) : '',
    piiTypes: Array.isArray(input.piiTypes) ? input.piiTypes.slice(0, 8) : [],
    regions: Array.isArray(input.regions) ? input.regions.map(normalizeRegion) : [],
    desktop: normalizeDesktopMeta(input.desktop),
    keystroke: normalizeKeystroke(input.keystroke),
    annotations: Array.isArray(input.annotations) ? input.annotations.map(normalizeAnnotation) : [],
    audio: normalizeStepAudio(input.audio),
    ocrStatus: OCR_STATUSES.includes(input.ocrStatus) ? input.ocrStatus : 'skipped',
  };
}

function normalizeRectInput(rect) {
  return {
    left: round(Number(rect.left) || 0, 2),
    top: round(Number(rect.top) || 0, 2),
    width: round(Math.max(0, Number(rect.width) || 0), 2),
    height: round(Math.max(0, Number(rect.height) || 0), 2),
  };
}

/**
 * Builds a full session record. `frames` is never stored on the session row in
 * IndexedDB (frames live in their own object store) but may be attached in
 * memory by the Studio and the exporter.
 */
export function createSession(input = {}) {
  const now = Date.now();
  const id = input.id || createId('session');
  const steps = (Array.isArray(input.steps) ? input.steps : []).slice(0, MAX_STEPS).map(createStep);
  return {
    id,
    schema: SESSION_SCHEMA_VERSION,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Untitled Demo',
    description: typeof input.description === 'string' ? input.description.slice(0, 500) : '',
    siteUrl: typeof input.siteUrl === 'string' ? input.siteUrl.slice(0, 500) : '',
    motion: typeof input.motion === 'string' && input.motion ? input.motion.slice(0, 24) : 'smooth',
    stageStyle: input.stageStyle === 'bleed' ? 'bleed' : 'framed',
    director: input.director && typeof input.director === 'object' ? JSON.parse(JSON.stringify(input.director)) : null,
    workflowPreset: WORKFLOW_PRESET_IDS.includes(input.workflowPreset) ? input.workflowPreset : null,
    retakeTarget: normalizeRetakeTarget(input.retakeTarget),
    projectId: projectKey(input.projectId) || projectKey(id),
    revisionId: projectKey(input.revisionId),
    ancestors: Array.isArray(input.ancestors) ? [...new Set(input.ancestors.map(projectKey).filter(Boolean))].slice(-2048) : [],
    historyOf: projectKey(input.historyOf),
    archivedAt: Number.isFinite(Number(input.archivedAt)) && Number(input.archivedAt) > 0 ? Math.trunc(Number(input.archivedAt)) : null,
    recordingState: ['recording', 'paused', 'complete', 'interrupted'].includes(input.recordingState) ? input.recordingState : null,
    createdAt: Number(input.createdAt) || now,
    updatedAt: Number(input.updatedAt) || now,
    viewport: {
      width: Math.max(1, Math.round(Number(input.viewport?.width) || steps[0]?.viewport?.width || 1280)),
      height: Math.max(1, Math.round(Number(input.viewport?.height) || steps[0]?.viewport?.height || 800)),
    },
    steps,
  };
}

export function normalizeRetakeTarget(input) {
  const sessionId = projectKey(input?.sessionId);
  const stepId = projectKey(input?.stepId);
  if (!sessionId || !stepId || !input.base || !Number.isFinite(Number(input.base.updatedAt))) return null;
  return { sessionId, stepId, base: { revisionId: projectKey(input.base.revisionId), updatedAt: Math.max(0, Number(input.base.updatedAt)) }, applied: input.applied === true };
}

/** Adds a step, keeping the session inside MAX_STEPS and refreshing updatedAt. */
export function addStep(session, stepInput) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: next, added: false, reason: 'step_limit_reached' };
  }
  next.steps.push(createStep(stepInput));
  next.updatedAt = Date.now();
  return { session: next, added: true };
}

export function updateStep(session, stepId, patch = {}) {
  const next = createSession(session);
  const index = next.steps.findIndex((s) => s.id === stepId);
  if (index === -1) return { session: next, updated: false };
  next.steps[index] = createStep({ ...next.steps[index], ...patch, id: stepId });
  next.updatedAt = Date.now();
  return { session: next, updated: true };
}

export function removeStep(session, stepId) {
  const next = createSession(session);
  const before = next.steps.length;
  next.steps = next.steps.filter((s) => s.id !== stepId);
  next.updatedAt = Date.now();
  return { session: next, removed: before !== next.steps.length };
}

export function moveStep(session, stepId, direction) {
  const next = createSession(session);
  const index = next.steps.findIndex((s) => s.id === stepId);
  const target = index + (direction === 'up' ? -1 : 1);
  if (index === -1 || target < 0 || target >= next.steps.length) {
    return { session: next, moved: false };
  }
  const [item] = next.steps.splice(index, 1);
  next.steps.splice(target, 0, item);
  next.updatedAt = Date.now();
  return { session: next, moved: true };
}

export function moveStepTo(session, fromIndex, toIndex) {
  const next = createSession(session);
  const from = Math.trunc(Number(fromIndex));
  const to = Math.trunc(Number(toIndex));
  if (from < 0 || from >= next.steps.length || to < 0 || to >= next.steps.length || from === to) {
    return { session: next, moved: false };
  }
  const [item] = next.steps.splice(from, 1);
  next.steps.splice(to, 0, item);
  next.updatedAt = Date.now();
  return { session: next, moved: true };
}

export function duplicateStep(session, stepId) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: next, duplicated: false, reason: 'step_limit_reached', step: null };
  }
  const index = next.steps.findIndex((s) => s.id === stepId);
  if (index === -1) return { session: next, duplicated: false, step: null };
  const source = next.steps[index];
  const copy = createStep({
    ...source,
    id: createId('step'),
    originId: null,
    label: source.label ? `${source.label} (copy)` : '',
    timestamp: Date.now(),
    regions: (source.regions || []).map((r) => ({ ...r })),
    desktop: source.desktop ? { ...source.desktop } : null,
    keystroke: source.keystroke ? { ...source.keystroke, keys: [...(source.keystroke.keys || [])] } : null,
    annotations: (source.annotations || []).map((a) => ({ ...a, id: createId('ann') })),
    audio: source.audio ? { ...source.audio } : null,
  });
  next.steps.splice(index + 1, 0, copy);
  next.updatedAt = Date.now();
  return { session: next, duplicated: true, step: copy };
}

/**
 * Inserts a new camera beat (`result` 1.0x overview pause or `pan` cursorless
 * zoom/focus) right after `afterStepId`, inheriting viewport geometry, URL,
 * desktop metadata and baked/existing redactions from the anchor step.
 */
export function insertKeyframeStep(session, afterStepId, overrides = {}) {
  const next = createSession(session);
  if (next.steps.length >= MAX_STEPS) {
    return { session: next, inserted: false, reason: 'step_limit_reached', step: null };
  }
  const idx = afterStepId ? next.steps.findIndex((s) => s.id === afterStepId) : -1;
  const anchorIdx = idx >= 0 ? idx : next.steps.length - 1;
  const anchor = anchorIdx >= 0 ? next.steps[anchorIdx] : null;
  const kind = overrides.kind === 'pan' ? 'pan' : 'result';
  const zoomEnabled = kind === 'pan';
  const created = createStep({
    viewport: anchor?.viewport,
    devicePixelRatio: anchor?.devicePixelRatio ?? 1,
    pageUrl: anchor?.pageUrl || '',
    desktop: anchor?.desktop ? { ...anchor.desktop } : null,
    regions: (anchor?.regions || []).map((r) => ({ ...r })),
    piiTypes: [...(anchor?.piiTypes || [])],
    id: createId('step'),
    originId: null,
    kind,
    zoomEnabled,
    scale: overrides.scale ?? (kind === 'pan' ? 1.4 : 1),
    nx: overrides.nx ?? anchor?.nx ?? 0.5,
    ny: overrides.ny ?? anchor?.ny ?? 0.5,
    rect: null,
    nRect: null,
    highlightEnabled: false,
    spotlight: false,
    durationMs: overrides.durationMs ?? 850,
    holdMs: overrides.holdMs ?? 1600,
    label: typeof overrides.label === 'string' ? overrides.label : '',
    timestamp: Date.now(),
  });
  const insertAt = anchorIdx >= 0 ? anchorIdx + 1 : next.steps.length;
  next.steps.splice(insertAt, 0, created);
  next.updatedAt = Date.now();
  return { session: next, inserted: true, step: created };
}

export function addRegion(session, stepId, region) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: next, added: false };
  step.regions.push(normalizeRegion(region));
  next.updatedAt = Date.now();
  return { session: next, added: true };
}

export function updateRegion(session, stepId, regionIndex, patch = {}) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step || regionIndex < 0 || regionIndex >= step.regions.length) {
    return { session: next, updated: false };
  }
  step.regions[regionIndex] = normalizeRegion({ ...step.regions[regionIndex], ...patch });
  next.updatedAt = Date.now();
  return { session: next, updated: true };
}

export function removeRegion(session, stepId, regionIndex) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step || regionIndex < 0 || regionIndex >= step.regions.length) {
    return { session: next, removed: false };
  }
  step.regions.splice(regionIndex, 1);
  next.updatedAt = Date.now();
  return { session: next, removed: true };
}

function regionIoU(a, b) {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const areaA = Math.max(1e-9, a.w * a.h);
  const areaB = Math.max(1e-9, b.w * b.h);
  return {
    iou: inter / Math.max(1e-9, areaA + areaB - inter),
    coverageOfA: inter / areaA,
  };
}

function urlOriginKey(rawUrl) {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!text) return '';
  try {
    return new URL(text).origin;
  } catch {
    return text.split(/[?#]/)[0];
  }
}

function stepsSharePageContext(a, b) {
  const aw = Number(a?.viewport?.width);
  const ah = Number(a?.viewport?.height);
  const bw = Number(b?.viewport?.width);
  const bh = Number(b?.viewport?.height);
  if (aw > 0 && ah > 0 && bw > 0 && bh > 0) {
    if (Math.abs((aw / ah) - (bw / bh)) > 0.12) return false;
  }
  const origA = urlOriginKey(a?.pageUrl);
  const origB = urlOriginKey(b?.pageUrl);
  if (origA || origB) return Boolean(origA && origB && origA === origB);

  const appA = typeof a?.desktop?.appName === 'string' ? a.desktop.appName.trim().toLowerCase() : '';
  const appB = typeof b?.desktop?.appName === 'string' ? b.desktop.appName.trim().toLowerCase() : '';
  if (appA || appB) return Boolean(appA && appB && appA === appB);

  return true;
}

/**
 * Copies redaction masks from `sourceStepId` onto other steps in `session`
 * (optionally constrained to steps from the same site/app viewport), skipping
 * targets that already have strong overlap (`IoU >= iouThreshold` or 90% coverage).
 */
export function syncRegionsAcrossSteps(session, sourceStepId, options = {}) {
  const next = createSession(session);
  const sourceStep = next.steps.find((s) => s.id === sourceStepId);
  if (!sourceStep || next.steps.length < 2) {
    return { session: next, stepsUpdated: 0, regionsAdded: 0, updatedStepIds: [] };
  }

  let sourceRegions;
  if (Number.isInteger(options.regionIndex) && options.regionIndex >= 0 && options.regionIndex < sourceStep.regions.length) {
    sourceRegions = [sourceStep.regions[options.regionIndex]];
  } else if (options.includeBaked === false) {
    sourceRegions = sourceStep.regions.filter((r) => !r.baked);
  } else {
    sourceRegions = [...sourceStep.regions];
  }

  if (!sourceRegions.length) {
    return { session: next, stepsUpdated: 0, regionsAdded: 0, updatedStepIds: [] };
  }

  const scope = options.scope === 'matching-page' ? 'matching-page' : 'all';
  const iouThreshold = Number.isFinite(Number(options.iouThreshold))
    ? clamp(options.iouThreshold, 0.2, 0.99)
    : 0.65;

  let regionsAdded = 0;
  const updatedStepIds = [];

  for (const target of next.steps) {
    if (target.id === sourceStep.id) continue;
    if (scope === 'matching-page' && !stepsSharePageContext(sourceStep, target)) continue;

    let addedToStep = false;
    for (const src of sourceRegions) {
      const covered = target.regions.some((existing) => {
        const { iou, coverageOfA } = regionIoU(src, existing);
        return iou >= iouThreshold || coverageOfA >= 0.9;
      });
      if (covered) continue;

      target.regions.push(normalizeRegion({ ...src, source: 'manual', baked: false }));
      regionsAdded += 1;
      addedToStep = true;
    }
    if (addedToStep) updatedStepIds.push(target.id);
  }

  if (regionsAdded > 0) next.updatedAt = Date.now();
  return { session: next, stepsUpdated: updatedStepIds.length, regionsAdded, updatedStepIds };
}

export function countRegions(session) {
  return (session?.steps || []).reduce((sum, step) => sum + (step.regions?.length || 0), 0);
}

/** Appends a normalized annotation to the target step. */
export function addAnnotation(session, stepId, annotation) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: next, added: false, annotation: null };
  const normalized = normalizeAnnotation(annotation);
  step.annotations.push(normalized);
  next.updatedAt = Date.now();
  return { session: next, added: true, annotation: normalized };
}

/** Updates an existing annotation by id on the target step. */
export function updateAnnotation(session, stepId, annotationId, patch = {}) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  const index = step ? step.annotations.findIndex((a) => a.id === annotationId) : -1;
  if (!step || index === -1) return { session: next, updated: false };
  step.annotations[index] = normalizeAnnotation({ ...step.annotations[index], ...patch, id: annotationId });
  next.updatedAt = Date.now();
  return { session: next, updated: true };
}

/** Removes an annotation by id from the target step. */
export function removeAnnotation(session, stepId, annotationId) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: next, removed: false };
  const before = step.annotations.length;
  step.annotations = step.annotations.filter((a) => a.id !== annotationId);
  next.updatedAt = Date.now();
  return { session: next, removed: before !== step.annotations.length };
}

/**
 * Reconciles a step's normalized coordinates with the *actual* captured frame.
 *
 * `window.innerHeight` and the area `captureVisibleTab` returns are not always the
 * same size (scrollbars, browser-chrome rounding, DPR rounding), which shifts every
 * hotspot and every blur region vertically by a few dozen pixels.
 *
 * The frame is ground truth, but it does not advertise its scale factor and
 * `devicePixelRatio` is unreliable under OS-level scaling. The horizontal axis has
 * no chrome to eat into it, so we derive the scale from it:
 *
 *   scale      = frameWidth / viewportWidth
 *   cssHeight  = frameHeight / scale        ← how much of the page was captured
 *   ny         *= viewportHeight / cssHeight
 *
 * At DPR 1.5 (frame 1800x1200 for a 1200x800 viewport) the scale is exactly 1.5 and
 * cssHeight is 800 — nothing changes. At DPR 2 with a 16 px difference the ratio is
 * 800/784 and the click lands where the user actually clicked.
 *
 * @param {object} step        step record with x/y and regions
 * @param {{width:number,height:number}} frameSize  captured bitmap size in device px
 * @returns {object} a corrected copy of the step (same object identity if nothing changed)
 */
/**
 * Reconciles normalized regions recorded against `reportedViewport` to the actual
 * captured bitmap size so capture-time redaction lands on the exact pixels.
 */
export function reconcileRegionsToFrame(regions, reportedViewport, frameSize) {
  const list = Array.isArray(regions) ? regions : [];
  if (!list.length) return [];
  const reportedW = Math.max(1, Number(reportedViewport?.width) || 0);
  const reportedH = Math.max(1, Number(reportedViewport?.height) || 0);
  const frameW = Number(frameSize?.width) || 0;
  const frameH = Number(frameSize?.height) || 0;
  if (!frameW || !frameH || !reportedW || !reportedH) return list.map(normalizeRegion);

  const scale = frameW / reportedW;
  const capturedCssH = frameH / scale;
  const ratio = reportedH / capturedCssH;
  if (Math.abs(ratio - 1) < 0.005) return list.map(normalizeRegion);

  return list.map((region) => {
    const y = clamp(region.y * ratio, 0, 1);
    return normalizeRegion({
      ...region,
      y,
      h: clamp(region.h * ratio, 0.001, Math.max(0.001, 1 - y)),
    });
  });
}

export function reconcileStepToFrame(step, frameSize) {
  const reportedW = Math.max(1, Number(step?.viewport?.width) || 0);
  const reportedH = Math.max(1, Number(step?.viewport?.height) || 0);
  const frameW = Number(frameSize?.width) || 0;
  const frameH = Number(frameSize?.height) || 0;
  if (!frameW || !frameH || !reportedW || !reportedH) return step;

  const scale = frameW / reportedW;
  const capturedCssH = frameH / scale;
  const ratio = reportedH / capturedCssH;

  // Ignore sub-percent noise: rounding is not worth a rescale.
  if (Math.abs(ratio - 1) < 0.005) return step;

  const ny = round(clamp((Number(step.y) || 0) / capturedCssH, 0, 1));
  const regions = reconcileRegionsToFrame(step.regions || [], step.viewport, frameSize);
  let nRect = step.nRect || null;
  if (nRect) {
    const ry = clamp(nRect.y * ratio, 0, 1);
    nRect = {
      x: nRect.x,
      y: round(ry),
      w: nRect.w,
      h: round(clamp(nRect.h * ratio, 0.002, Math.max(0.002, 1 - ry))),
    };
  }

  return {
    ...step,
    nx: round(clamp((Number(step.x) || 0) / reportedW, 0, 1)),
    ny,
    nRect,
    regions,
    viewport: { width: Math.round(reportedW), height: round(capturedCssH, 2) },
  };
}

/**
 * Cheap title heuristic used when a recording stops: prefer the page title,
 * otherwise fall back to the first captured label.
 */
export function guessTitle({ pageTitle, siteUrl, steps } = {}) {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const title = clean(pageTitle);
  if (title) return title.slice(0, 100);
  try {
    if (siteUrl) return `${new URL(siteUrl).hostname} demo`;
  } catch {
    /* ignore malformed URLs */
  }
  const firstLabel = clean(steps?.[0]?.label);
  if (firstLabel) return firstLabel.slice(0, 100);
  return 'Untitled Demo';
}
