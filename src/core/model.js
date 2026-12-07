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

export const SESSION_SCHEMA_VERSION = 2;

/** Hard cap that keeps exported single-file HTML inside a sane size budget. */
export const MAX_STEPS = 40;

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
export function normalizeRegion(region) {
  const x = clamp(region?.x, 0, 1);
  const y = clamp(region?.y, 0, 1);
  const w = clamp(region?.w, 0.001, 1 - x);
  const h = clamp(region?.h, 0.001, 1 - y);
  return {
    x: round(x),
    y: round(y),
    w: round(w),
    h: round(h),
    mode: region?.mode === 'blur' ? 'blur' : 'pixelate',
    source: region?.source === 'manual' ? 'manual' : 'auto',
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
export function createStep(input = {}) {
  const viewport = {
    width: Math.max(1, Math.round(Number(input.viewport?.width) || 1280)),
    height: Math.max(1, Math.round(Number(input.viewport?.height) || 800)),
  };
  const point =
    Number.isFinite(input.nx) && Number.isFinite(input.ny)
      ? { x: round(clamp(input.nx, 0, 1)), y: round(clamp(input.ny, 0, 1)) }
      : normalizePoint(input.x ?? viewport.width / 2, input.y ?? viewport.height / 2, viewport);

  return {
    id: input.id || createId('step'),
    label: typeof input.label === 'string' ? input.label.slice(0, 240) : '',
    note: typeof input.note === 'string' ? input.note.slice(0, 600) : '',
    selector: typeof input.selector === 'string' ? input.selector.slice(0, 400) : '',
    nx: point.x,
    ny: point.y,
    x: round(input.x ?? point.x * viewport.width, 2),
    y: round(input.y ?? point.y * viewport.height, 2),
    viewport,
    devicePixelRatio: clamp(input.devicePixelRatio ?? 1, 0.5, 4),
    rect: input.rect && typeof input.rect === 'object' ? normalizeRectInput(input.rect) : null,
    scroll: {
      x: Math.max(0, Number(input.scroll?.x) || 0),
      y: Math.max(0, Number(input.scroll?.y) || 0),
    },
    scale: clamp(input.scale ?? 1.55, 1, 2.6),
    timestamp: Number(input.timestamp) || Date.now(),
    durationMs: clamp(input.durationMs ?? 900, 200, 6000),
    frameId: input.frameId || null,
    piiTypes: Array.isArray(input.piiTypes) ? input.piiTypes.slice(0, 8) : [],
    regions: Array.isArray(input.regions) ? input.regions.map(normalizeRegion) : [],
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
  const steps = (Array.isArray(input.steps) ? input.steps : []).slice(0, MAX_STEPS).map(createStep);
  return {
    id: input.id || createId('session'),
    schema: SESSION_SCHEMA_VERSION,
    title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 120) : 'Untitled Demo',
    description: typeof input.description === 'string' ? input.description.slice(0, 500) : '',
    siteUrl: typeof input.siteUrl === 'string' ? input.siteUrl.slice(0, 500) : '',
    createdAt: Number(input.createdAt) || now,
    updatedAt: Number(input.updatedAt) || now,
    viewport: {
      width: Math.max(1, Math.round(Number(input.viewport?.width) || steps[0]?.viewport?.width || 1280)),
      height: Math.max(1, Math.round(Number(input.viewport?.height) || steps[0]?.viewport?.height || 800)),
    },
    steps,
  };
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

export function addRegion(session, stepId, region) {
  const next = createSession(session);
  const step = next.steps.find((s) => s.id === stepId);
  if (!step) return { session: next, added: false };
  step.regions.push(normalizeRegion(region));
  next.updatedAt = Date.now();
  return { session: next, added: true };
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

export function countRegions(session) {
  return (session?.steps || []).reduce((sum, step) => sum + (step.regions?.length || 0), 0);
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
  const regions = (step.regions || []).map((region) => {
    const y = clamp(region.y * ratio, 0, 1);
    return normalizeRegion({
      ...region,
      y,
      h: clamp(region.h * ratio, 0.001, 1 - y),
    });
  });

  return {
    ...step,
    nx: round(clamp((Number(step.x) || 0) / reportedW, 0, 1)),
    ny,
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
