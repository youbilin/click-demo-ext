/**
 * Motion engine — pure math for the Screen-Studio-style "camera" that pans and
 * zooms over a captured screenshot, plus the smoothed cursor trail that glides
 * between consecutive clicks.
 *
 * Everything here is resolution independent: the camera is expressed as a zoom
 * factor plus a *normalized* translation (fractions of the frame box), so the
 * exact same numbers drive a 480 px embed card and a 1920 px full-bleed player.
 */

import { clamp, round } from './model.js';

/** Named easing curves as cubic-bezier control points. */
export const EASINGS = {
  smooth: [0.22, 1, 0.36, 1],
  spring: [0.34, 1.56, 0.64, 1],
  glide: [0.4, 0, 0.2, 1],
  snap: [0.16, 1.02, 0.32, 1],
  linear: [0, 0, 1, 1],
};

export const DEFAULT_MOTION = {
  easing: 'smooth',
  minScale: 1,
  maxScale: 2.6,
  defaultScale: 1.55,
  transitionMs: 900,
  holdMs: 1400,
  cursorSamples: 24,
  hotspotRadiusPx: 26,
};

/** Solves a CSS cubic-bezier easing for a normalized time t in 0..1. */
export function cubicBezierEase(t, curve = EASINGS.smooth) {
  const [p1x, p1y, p2x, p2y] = curve;
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const bezier = (u, a, b) => 3 * a * u * (1 - u) ** 2 + 3 * b * u ** 2 * (1 - u) + u ** 3;
  const slope = (u, a, b) => 3 * a * (1 - u) ** 2 + 6 * (b - a) * u * (1 - u) + 3 * (1 - b) * u ** 2;

  // Newton-Raphson, with a bisection fallback for the flat parts of the curve.
  let u = x;
  for (let i = 0; i < 8; i += 1) {
    const dx = bezier(u, p1x, p2x) - x;
    if (Math.abs(dx) < 1e-6) return round(bezier(u, p1y, p2y), 5);
    const d = slope(u, p1x, p2x);
    if (Math.abs(d) < 1e-6) break;
    u -= dx / d;
  }

  let lo = 0;
  let hi = 1;
  u = x;
  for (let i = 0; i < 24; i += 1) {
    const value = bezier(u, p1x, p2x);
    if (Math.abs(value - x) < 1e-6) break;
    if (value < x) lo = u;
    else hi = u;
    u = (lo + hi) / 2;
  }
  return round(bezier(u, p1y, p2y), 5);
}

/**
 * Camera for a focus point expressed as normalized fractions (0..1).
 *
 * With `transform: translate(tx, ty) scale(s)` and `transform-origin: 0 0` on a
 * box of width W, a focus at fraction fx lands in the middle of the viewport
 * when `tx = 0.5 - s * fx` (in fractions of W). The clamp keeps the image from
 * peeling away from the frame edges.
 */
export function computeCamera(fx, fy, scale, options = {}) {
  const s = clamp(scale ?? DEFAULT_MOTION.defaultScale, options.minScale ?? DEFAULT_MOTION.minScale, options.maxScale ?? DEFAULT_MOTION.maxScale);
  const x = clamp(fx, 0, 1);
  const y = clamp(fy, 0, 1);
  return {
    scale: round(s),
    tx: round(clamp(0.5 - s * x, 1 - s, 0)),
    ty: round(clamp(0.5 - s * y, 1 - s, 0)),
    fx: round(x),
    fy: round(y),
  };
}

/**
 * Legacy-compatible keyframe helper: clamped `transform-origin` percentages plus
 * duration. Kept exported because the Studio inspector and the public docs use it.
 */
export function computeZoomKeyframe(clickPoint, viewport, scale = DEFAULT_MOTION.defaultScale, options = {}) {
  const width = Math.max(1, Number(viewport?.width) || 1280);
  const height = Math.max(1, Number(viewport?.height) || 720);
  const camera = computeCamera((Number(clickPoint?.x) || 0) / width, (Number(clickPoint?.y) || 0) / height, scale, options);

  return {
    originXPercent: round(clamp(camera.fx * 100, 0, 100), 2),
    originYPercent: round(clamp(camera.fy * 100, 0, 100), 2),
    scale: camera.scale,
    translateXPercent: round(camera.tx * 100, 3),
    translateYPercent: round(camera.ty * 100, 3),
    durationMs: clamp(options.transitionMs ?? DEFAULT_MOTION.transitionMs, 120, 4000),
  };
}

/**
 * Picks a zoom level that makes the clicked element readable: aim for the
 * element to occupy about `targetFraction` of the frame's short edge.
 */
export function suggestScale(rect, viewport, targetFraction = 0.34) {
  const vw = Math.max(1, Number(viewport?.width) || 1280);
  const vh = Math.max(1, Number(viewport?.height) || 800);
  const w = Number(rect?.width) || 0;
  const h = Number(rect?.height) || 0;
  if (w <= 0 || h <= 0) return DEFAULT_MOTION.defaultScale;

  const shortEdge = Math.min(vw, vh);
  const elementShortEdge = Math.max(8, Math.min(w, h));
  const ideal = (shortEdge * targetFraction) / elementShortEdge;
  return round(clamp(ideal, 1.15, DEFAULT_MOTION.maxScale), 2);
}

function cubicPoint(p0, p1, p2, p3, t) {
  const mt = 1 - t;
  return (
    mt * mt * mt * p0 +
    3 * mt * mt * t * p1 +
    3 * mt * t * t * p2 +
    t * t * t * p3
  );
}

/**
 * Catmull-Rom style trail between two normalized points. A slight perpendicular
 * bow makes the cursor feel human instead of robotic.
 */
export function buildTrail(from, to, samples = DEFAULT_MOTION.cursorSamples, bow = 0.12) {
  const count = clamp(Math.round(samples), 2, 96);
  const x0 = clamp(from?.x ?? 0, 0, 1);
  const y0 = clamp(from?.y ?? 0, 0, 1);
  const x3 = clamp(to?.x ?? x0, 0, 1);
  const y3 = clamp(to?.y ?? y0, 0, 1);

  const dx = x3 - x0;
  const dy = y3 - y0;
  const distance = Math.hypot(dx, dy);
  if (distance < 0.0005) {
    return [
      { t: 0, x: round(x0), y: round(y0) },
      { t: 1, x: round(x3), y: round(y3) },
    ];
  }

  // Control points bow away from the straight line, scaled by the travel length.
  const nx = -dy / distance;
  const ny = dx / distance;
  const amount = clamp(distance * bow, 0, 0.35);
  const x1 = x0 + dx * 0.35 + nx * amount;
  const y1 = y0 + dy * 0.35 + ny * amount;
  const x2 = x0 + dx * 0.72 + nx * amount * 0.55;
  const y2 = y0 + dy * 0.72 + ny * amount * 0.55;

  const points = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    points.push({
      t: round(t, 4),
      x: round(clamp(cubicPoint(x0, x1, x2, x3, t), 0, 1)),
      y: round(clamp(cubicPoint(y0, y1, y2, y3, t), 0, 1)),
    });
  }
  return points;
}

/**
 * Assembles the full playback timeline: one scene per step with its camera, its
 * redaction regions, the incoming cursor trail and the absolute start time.
 *
 * `totalMs` is the duration of the whole autoplay run.
 */
export function buildTimeline(session, options = {}) {
  const motion = { ...DEFAULT_MOTION, ...(options.motion || {}) };
  const steps = Array.isArray(session?.steps) ? session.steps : [];
  const easingCurve = EASINGS[motion.easing] || EASINGS.smooth;

  let clock = 0;
  let previousPoint = null;
  const scenes = steps.map((step, index) => {
    const point = { x: step.nx, y: step.ny };
    const scale = clamp(step.scale ?? suggestScale(step.rect, step.viewport ?? session?.viewport), motion.minScale, motion.maxScale);
    const camera = computeCamera(point.x, point.y, scale, motion);
    const durationMs = clamp(step.durationMs ?? motion.transitionMs, 160, 6000);
    const holdMs = clamp(index === steps.length - 1 ? (options.finalHoldMs ?? 2200) : motion.holdMs, 400, 12000);

    const trail = previousPoint ? buildTrail(previousPoint, point, motion.cursorSamples) : [];
    const startMs = clock;

    clock += durationMs + holdMs;
    previousPoint = point;

    return {
      index,
      id: step.id,
      label: step.label || `Step ${index + 1}`,
      note: step.note || '',
      selector: step.selector || '',
      point: { x: round(point.x), y: round(point.y) },
      camera,
      viewport: step.viewport || session?.viewport || { width: 1280, height: 800 },
      durationMs,
      holdMs,
      startMs,
      endMs: clock,
      trail,
      regions: (step.regions || []).map((region) => ({ ...region })),
      frameId: step.frameId || null,
      piiTypes: step.piiTypes || [],
    };
  });

  return {
    easing: motion.easing,
    easingCurve,
    scenes,
    totalMs: clock,
    stepCount: scenes.length,
  };
}

/**
 * Interpolates the camera between two scenes at a normalized progress t. Used by
 * the player for scrubbing and by tests to prove monotonic, bounded motion.
 */
export function lerpCamera(from, to, progress) {
  const e = cubicBezierEase(progress, EASINGS.smooth);
  const lerp = (a, b) => round(a + (b - a) * e);
  return {
    scale: round(from.scale + (to.scale - from.scale) * e, 4),
    tx: lerp(from.tx, to.tx),
    ty: lerp(from.ty, to.ty),
    fx: lerp(from.fx, to.fx),
    fy: lerp(from.fy, to.fy),
  };
}

/** Returns the scene index that owns a given absolute playhead time. */
export function sceneAtTime(timeline, timeMs) {
  const scenes = timeline?.scenes || [];
  if (!scenes.length) return 0;
  const t = clamp(timeMs, 0, timeline.totalMs);
  for (let i = 0; i < scenes.length; i += 1) {
    if (t < scenes[i].endMs) return i;
  }
  return scenes.length - 1;
}
