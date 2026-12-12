/**
 * Motion engine — pure math for the Screen-Studio-style "camera" that pans and
 * zooms over a captured screenshot, plus the smoothed cursor trail that glides
 * between consecutive clicks.
 *
 * Everything here is resolution independent: the camera is expressed as a zoom
 * factor plus a *normalized* translation (fractions of the frame box), so the
 * exact same numbers drive a 480 px embed card and a 1920 px full-bleed player.
 */

import { captureSceneToStep, clamp, getVisualScenes, normalizeCameraBlock, normalizeCameraPolicy, normalizeTransition, round } from './model.js';
import { containFrame, fitStepToFrame } from './frame-fit.js';
import { buildTypingSchedule } from './typing-renderer.js';
import { normalizeDirector, resolveMotionPacing } from './director.js';
import { normalizeTimeCuts, outputTimeForSource, sourceTimeForOutput } from './time-edits.js';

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
 * Projects a normalized point in image space (0..1) into stage space (0..1)
 * under the given camera transform (`translate(tx, ty) scale(scale)`).
 */
export function projectPoint(point, camera) {
  const x = clamp(point?.x ?? 0.5, 0, 1);
  const y = clamp(point?.y ?? 0.5, 0, 1);
  const tx = Number(camera?.tx) || 0;
  const ty = Number(camera?.ty) || 0;
  const s = Number(camera?.scale) || 1;
  return {
    x: round(tx + s * x, 5),
    y: round(ty + s * y, 5),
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

/**
 * Context-aware auto-zoom multiplier used during recording and Studio's "Auto"
 * button:
 *  - result / disabled zoom -> 1.0x full overview
 *  - small icons/buttons/compact inputs -> 1.75x - 2.15x
 *  - medium controls/menus/wide inputs -> 1.35x - 1.65x
 *  - large panels/containers -> 1.0x - 1.25x
 */
export function suggestScaleForStep(step, viewport) {
  if (!step || step.kind === 'result' || step.zoomEnabled === false) return 1;
  const vw = Math.max(1, Number(viewport?.width || step.viewport?.width) || 1280);
  const vh = Math.max(1, Number(viewport?.height || step.viewport?.height) || 800);
  const rect = step.rect;
  const w = Number(rect?.width) || 0;
  const h = Number(rect?.height) || 0;
  if (w <= 0 || h <= 0) return 1.55;

  const areaRatio = (w * h) / (vw * vh);
  const shortEdge = Math.min(w, h);
  const widthRatio = w / vw;
  const heightRatio = h / vh;

  // Never zoom so close that the clicked element overflows the zoomed viewport.
  const fitCap = clamp(Math.min(0.82 / Math.max(0.1, widthRatio), 0.78 / Math.max(0.1, heightRatio)), 1, 2.15);

  // Giant panels / full-screen containers should stay at 1.0x overview.
  if (areaRatio >= 0.16 || (widthRatio > 0.78 && heightRatio > 0.25)) return 1;
  if (areaRatio >= 0.08) return round(Math.min(fitCap, 1.2), 2);
  if (areaRatio >= 0.025 || widthRatio >= 0.42) {
    return round(Math.min(fitCap, clamp(1.35 + (0.08 - areaRatio) * 3.5, 1.35, 1.6)), 2);
  }
  // Compact buttons, tabs, icon triggers, short inputs: zoom cleanly into detail.
  if (shortEdge <= 48) {
    const boost = clamp((48 - shortEdge) / 36, 0, 1);
    return round(Math.min(fitCap, clamp(1.75 + boost * 0.35, 1.75, 2.15)), 2);
  }
  return round(Math.min(fitCap, clamp(1.5 + (0.03 - areaRatio) * 10, 1.45, 1.85)), 2);
}

export function cursorKindForStep(kind) {
  if (kind === 'result' || kind === 'pan') return 'none';
  if (kind === 'input') return 'text';
  return 'pointer';
}

/**
 * Returns the 3 explicit cursor gesture identifiers for a step:
 *  - moving: 'arrow'
 *  - hover:  'hover-text' | 'hover-hand'
 *  - click:  'click-text' | 'click-hand'
 */
export function cursorGesturesForStep(kind) {
  if (kind === 'result' || kind === 'pan') return { move: 'none', hover: 'none', click: 'none' };
  if (kind === 'input') return { move: 'arrow', hover: 'hover-text', click: 'click-text' };
  return { move: 'arrow', hover: 'hover-hand', click: 'click-hand' };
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
  const stageStyle = options.stageStyle || session?.stageStyle || 'framed';
  const director = normalizeDirector(options.director || session?.director, { stageStyle });
  const pacing = resolveMotionPacing(director);
  const hasExplicitPacing = Boolean(options.director?.pacing || session?.director?.pacing);
  const sessionEasing =
    session?.motion && EASINGS[session.motion]
      ? session.motion
      : pacing.easing || DEFAULT_MOTION.easing;
  const motion = {
    ...DEFAULT_MOTION,
    easing: hasExplicitPacing && !session?.motion ? pacing.easing : sessionEasing,
    durationMs: pacing.durationMs,
    holdMs: pacing.holdMs,
    ...(options.motion || {}),
  };
  const visual = getVisualScenes(session);
  const steps = visual.map((scene) => scene.type === 'capture-step' ? captureSceneToStep(scene)
    : { ...scene, kind: 'result', zoomEnabled: false, nx: 0.5, ny: 0.5, viewport: session?.viewport });
  const easingCurve = EASINGS[motion.easing] || EASINGS.smooth;

  let clock = 0;
  let previousScene = null;
  const scenes = steps.map((original, index) => {
    const frameFit = options.fitViewport ? containFrame(original.viewport, options.fitViewport) : null;
    const step = frameFit ? fitStepToFrame(original, frameFit) : original;
    const point = { x: step.nx, y: step.ny };
    const zoomEnabled = step.zoomEnabled === false || step.kind === 'result' ? false : true;
    const rawScale = zoomEnabled
      ? (step.scale ?? suggestScaleForStep(step, step.viewport ?? session?.viewport))
      : 1;
    const minFitScale = zoomEnabled && frameFit && Math.min(frameFit.w, frameFit.h) < 0.72
      ? clamp(0.92 / Math.max(0.45, Math.min(frameFit.w, frameFit.h)), 1, 2.15)
      : 1;
    const scale = clamp(Math.max(rawScale, minFitScale), motion.minScale, motion.maxScale);
    const camera = computeCamera(point.x, point.y, scale, motion);

    // Clear, predictable transition label:
    //  - 'result'   : closing result overview (1.0x, no cursor)
    //  - 'overview' : 1.0x full-screen step (zoom disabled or giant target)
    //  - 'focus'    : 1.0x overview -> arrow glide -> hover -> zoom in -> click -> pull back to 1.0x
    const transition =
      step.kind === 'result'
        ? 'result'
        : step.kind === 'pan'
          ? 'pan'
          : zoomEnabled && scale > 1.04
            ? 'focus'
            : 'overview';

    const baseDuration = hasExplicitPacing
      ? (step.durationMs && step.durationMs !== 900 ? Math.round(step.durationMs / pacing.speed) : motion.durationMs)
      : (step.durationMs ?? motion.durationMs);
    const sceneVoiceEnd = (session?.tracks?.audio?.voiceovers || []).filter((clip) => clip.sceneId === step.id)
      .reduce((end, clip) => Math.max(end, (Number(clip.offsetMs ?? 120)) + (Number(clip.durationMs) || 0) + 250), 0);
    const durationMs = step.type && step.type !== 'capture-step' ? step.fixedDuration ? step.durationMs : Math.max(step.durationMs, sceneVoiceEnd) : clamp(baseDuration, 260, 6000);
    const defaultHold = index === steps.length - 1 ? (options.finalHoldMs ?? Math.max(motion.holdMs, 1800)) : motion.holdMs;
    const baseHold = hasExplicitPacing && step.holdMs
      ? Math.round(step.holdMs / pacing.speed)
      : (step.holdMs ?? defaultHold);
    const audioNeedHold = Math.max(0, sceneVoiceEnd - durationMs, (step.audio?.durationMs || 0) + 250 - durationMs);
    const typingSchedule = buildTypingSchedule(step, durationMs);
    const typingNeedHold = typingSchedule ? typingSchedule.endMs + typingSchedule.settleMs + 300 - durationMs : 0;
    const holdMs = step.type && step.type !== 'capture-step' ? 0 : clamp(Math.max(baseHold, audioNeedHold, typingNeedHold), 450, Math.max(3600000, typingNeedHold));

    const trail = previousScene ? buildTrail(previousScene.point, point, motion.cursorSamples) : [];
    const startMs = clock;

    clock += durationMs + holdMs;

    const built = {
      index,
      id: step.id,
      type: step.type || 'capture-step',
      entry: step.entry || null,
      props: step.props || {},
      skillId: step.skillId || null,
      src: step.src || null,
      trimStartMs: step.trimStartMs || 0,
      playbackRate: step.playbackRate || 1,
      kind: step.kind || 'click',
      cursorKind: cursorKindForStep(step.kind || 'click'),
      gestures: cursorGesturesForStep(step.kind || 'click'),
      transition,
      sceneTransition: normalizeTransition(step.transition),
      ...(step.groundVariant ? { groundVariant: step.groundVariant } : {}),
      ...(step.energyLevel ? { energyLevel: step.energyLevel } : {}),
      ...(step.chapterId ? { chapterId: step.chapterId } : {}),
      ...(step.chapterTitle ? { chapterTitle: step.chapterTitle } : {}),
      ...(Number(step.audioLeadMs) > 0 ? { audioLeadMs: clamp(step.audioLeadMs, 0, 600) } : {}),
      ...(Number(step.audioTailMs) > 0 ? { audioTailMs: clamp(step.audioTailMs, 0, 600) } : {}),
      zoomEnabled,
      pageUrl: step.pageUrl || '',
      label: step.label || `Step ${index + 1}`,
      note: step.note || '',
      calloutTitle: step.calloutTitle || '',
      calloutBody: step.calloutBody || '',
      spotlight: step.spotlight !== false,
      highlightEnabled: step.highlightEnabled !== false,
      selector: step.selector || '',
      point: { x: round(point.x), y: round(point.y) },
      nRect: step.nRect || null,
      camera,
      viewport: step.viewport || session?.viewport || { width: 1280, height: 800 },
      ...(frameFit ? { frameFit } : {}),
      durationMs,
      holdMs,
      startMs,
      endMs: clock,
      hasNext: index < steps.length - 1,
      trail,
      regions: (step.regions || []).map((region) => ({ ...region })),
      annotations: Array.isArray(step.annotations) ? step.annotations.map((ann) => ({ ...ann })) : [],
      keystroke: step.keystroke ? { ...step.keystroke } : null,
      desktop: step.desktop ? { ...step.desktop } : null,
      audio: step.audio ? { ...step.audio } : null,
      frameId: step.frameId || null,
      afterFrameId: step.afterFrameId || null,
      frame: step.frame || null,
      input: step.input || null,
      typingSchedule,
      piiTypes: step.piiTypes || [],
    };
    previousScene = built;
    return built;
  });

  const cuts = normalizeTimeCuts(director.timelineCuts, clock);
  return {
    easing: motion.easing,
    easingCurve,
    stageStyle,
    siteUrl: session?.siteUrl || '',
    director,
    pacing,
    cameraTrack: planCameraTrack(scenes, director.cameraPolicy, session?.tracks?.camera || []),
    scenes,
    sourceTotalMs: clock,
    cuts,
    totalMs: outputTimeForSource(clock, cuts),
    stepCount: scenes.length,
  };
}

/**
 * Interpolates the camera between two scenes at a normalized progress t. Used by
 * the player for scrubbing and by tests to prove monotonic, bounded motion.
 */
export function lerpCamera(from, to, progress, curve = EASINGS.smooth) {
  const e = cubicBezierEase(progress, curve);
  const lerp = (a, b) => round(a + (b - a) * e);
  return {
    scale: round(from.scale + (to.scale - from.scale) * e, 4),
    tx: lerp(from.tx, to.tx),
    ty: lerp(from.ty, to.ty),
    fx: lerp(from.fx, to.fx),
    fy: lerp(from.fy, to.fy),
  };
}

/** The inset visible source rectangle, rather than distance alone, decides locks. */
export function cameraSafeBox(camera, fraction = 0.70) {
  const scale = Math.max(1, camera.scale);
  const inset = (1 - fraction) / (2 * scale);
  return {
    x: -camera.tx / scale + inset, y: -camera.ty / scale + inset,
    w: fraction / scale, h: fraction / scale,
  };
}

function sceneCamera(scene, policy) {
  return scene.camera || computeCamera(scene.target?.nx ?? scene.nx ?? 0.5, scene.target?.ny ?? scene.ny ?? 0.5,
    scene.zoomEnabled === false || ['result', 'overview'].includes(scene.kind) ? 1 : scene.scale ?? policy.defaultScale);
}

function cameraPoint(scene) {
  return scene.point || { x: scene.target?.nx ?? scene.nx ?? 0.5, y: scene.target?.ny ?? scene.ny ?? 0.5 };
}

function insideSafeBox(scene, camera, fraction) {
  const box = cameraSafeBox(camera, fraction);
  const point = cameraPoint(scene);
  const rect = scene.nRect || scene.target?.nRect;
  const fits = (x, y, w = 0, h = 0) => x >= box.x && y >= box.y && x + w <= box.x + box.w && y + h <= box.y + box.h;
  return fits(point.x, point.y) && (!rect || fits(rect.x, rect.y, rect.w, rect.h));
}

/**
 * Plans connected Z1 blocks. Repeated actions in one safe zone never zoom out;
 * panning preserves scale and page/type changes introduce a deliberate overview.
 * Pure time keyframes make forward playback, scrubbing and export identical.
 */
export function planCameraTrack(visualScenes, rawPolicy = {}, manualCameraBlocks = []) {
  const policy = normalizeCameraPolicy(rawPolicy);
  const overview = computeCamera(0.5, 0.5, 1);
  const blocks = [];
  let current = overview;
  let previous = null;
  let focusedMoves = 0;
  let clock = 0;
  const frame = (timeMs, camera, easing = 'smooth') => ({ timeMs, fx: camera.fx, fy: camera.fy, scale: camera.scale, easing });
  for (const scene of visualScenes || []) {
    const startMs = Number.isFinite(scene.startMs) ? scene.startMs : clock;
    const actionMs = Math.max(1, Number(scene.durationMs) || 900);
    const endMs = scene.endMs ?? startMs + actionMs + (scene.holdMs ?? 1400);
    clock = endMs;
    const target = sceneCamera(scene, policy);
    const point = cameraPoint(scene);
    const prevPoint = previous ? cameraPoint(previous) : point;
    const page = scene.pageUrl || scene.target?.pageUrl || scene.desktop?.windowTitle || '';
    const prevPage = previous?.pageUrl || previous?.target?.pageUrl || previous?.desktop?.windowTitle || '';
    const typeChange = previous && (scene.type || 'capture-step') !== (previous.type || 'capture-step');
    const pageChange = previous && policy.pullOutOnPageChange && page !== prevPage;
    const isOverview = ['result', 'overview'].includes(scene.kind) || scene.zoomEnabled === false || (scene.type && scene.type !== 'capture-step');
    const reset = policy.mode === 'classic' || typeChange || pageChange || isOverview
      || (focusedMoves >= policy.maxConsecutiveZoomSteps && !insideSafeBox(scene, current, policy.safeZoneFraction));
    if (reset && blocks.length) {
      const block = blocks[blocks.length - 1];
      const pullMs = Math.min(360, (block.endMs - block.startMs) * 0.25);
      block.keyframes.push(frame(block.endMs - pullMs, current), frame(block.endMs, overview, 'glide'));
      block.pullOutAfterMs = pullMs;
      current = overview;
      focusedMoves = 0;
    }

    let action = 'focus';
    let targetCamera = target;
    let keys;
    if (isOverview || target.scale <= 1.04) {
      action = 'overview'; targetCamera = overview;
      keys = [frame(startMs, current), frame(Math.min(endMs, startMs + actionMs * 0.85), overview, 'glide')];
    } else if (policy.mode !== 'classic' && current.scale > 1.04 && !reset && policy.mode === 'calm' && insideSafeBox(scene, current, policy.safeZoneFraction)) {
      action = 'lock'; targetCamera = current;
      keys = [frame(startMs, current)];
    } else if (policy.mode !== 'classic' && current.scale > 1.04 && !reset && Math.hypot(point.x - prevPoint.x, point.y - prevPoint.y) <= policy.panMaxDiagonal) {
      action = 'pan';
      targetCamera = computeCamera(target.fx, target.fy, current.scale);
      keys = [frame(startMs, current), frame(Math.min(endMs, startMs + actionMs * 0.85), targetCamera, 'glide')];
      focusedMoves++;
    } else if (current.scale > 1.04 && !reset) {
      action = 'arc';
      const middle = computeCamera((current.fx + target.fx) / 2, (current.fy + target.fy) / 2, Math.max(1, current.scale * 0.72));
      keys = [frame(startMs, current), frame(startMs + actionMs * 0.4, middle, 'glide'), frame(startMs + actionMs * 0.85, target, 'glide')];
      focusedMoves++;
    } else {
      keys = [frame(startMs, overview), frame(startMs + actionMs * 0.5, overview), frame(Math.min(endMs, startMs + actionMs * 0.82), target)];
      focusedMoves = 1;
    }
    const last = blocks[blocks.length - 1];
    if (last && ['lock', 'pan'].includes(action) && !reset) {
      last.endMs = endMs;
      last.keyframes.push(...keys);
      last.sceneIds.push(scene.id);
    } else blocks.push({ id: `cam_${scene.id}`, source: 'auto', startMs, endMs, keyframes: keys, pullOutAfterMs: 0, sceneIds: [scene.id], action });
    current = targetCamera;
    previous = scene;
  }
  const manual = (manualCameraBlocks || []).filter((block) => block.source === 'manual').map(normalizeCameraBlock);
  return [...blocks.map((block) => ({ ...block, keyframes: block.keyframes.sort((a, b) => a.timeMs - b.timeMs) })), ...manual];
}

export function sampleCameraTrack(track, timeMs) {
  const covers = (block) => timeMs >= block.startMs && timeMs < block.endMs;
  const block = (track || []).find((item) => item.source === 'manual' && covers(item))
    || (track || []).find(covers) || (track || []).filter((item) => item.source !== 'manual').at(-1);
  if (!block?.keyframes?.length) return null;
  const keys = block.keyframes;
  let from = keys[0];
  for (let i = 1; i < keys.length; i++) {
    const to = keys[i];
    if (timeMs < to.timeMs) {
      return lerpCamera(computeCamera(from.fx, from.fy, from.scale), computeCamera(to.fx, to.fy, to.scale),
        clamp((timeMs - from.timeMs) / Math.max(1, to.timeMs - from.timeMs), 0, 1), EASINGS[to.easing] || EASINGS.smooth);
    }
    from = to;
  }
  return computeCamera(from.fx, from.fy, from.scale);
}

/** Returns the scene index that owns a given absolute playhead time. */
export function sceneAtTime(timeline, timeMs) {
  return sourceSceneAtTime(timeline, sourceTimeForOutput(timeMs, timeline?.cuts));
}
function sourceSceneAtTime(timeline, timeMs) {
  const scenes = timeline?.scenes || [];
  if (!scenes.length) return 0;
  const t = clamp(timeMs, 0, timeline.sourceTotalMs ?? timeline.totalMs);
  for (let i = 0; i < scenes.length; i += 1) {
    if (t < scenes[i].endMs) return i;
  }
  return scenes.length - 1;
}

/**
 * Underdamped second-order spring easing (`t` in [0..1]) with crisp overshoot settle.
 */
export function springEase(t, stiffness = 95, damping = 16) {
  const x = clamp(Number(t) || 0, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const omega = Math.sqrt(Math.max(10, stiffness));
  const zeta = clamp(damping / (2 * omega), 0.1, 0.99);
  const wd = omega * Math.sqrt(Math.max(0.01, 1 - zeta * zeta));
  const evalSpring = (u) => 1 - Math.exp(-zeta * omega * u) * (Math.cos(wd * u) + ((zeta * omega) / wd) * Math.sin(wd * u));
  const at1 = evalSpring(1) || 1;
  return round(evalSpring(x) / at1, 5);
}

function sampleTrailPoint(trail, progress, fallback) {
  if (!trail || trail.length < 2) return fallback;
  if (progress > 1) {
    const a = trail[trail.length - 2];
    const b = trail[trail.length - 1];
    const extra = (progress - 1) * 0.55;
    return {
      x: clamp(b.x + (b.x - a.x) * extra, 0, 1),
      y: clamp(b.y + (b.y - a.y) * extra, 0, 1),
    };
  }
  const p = clamp(progress, 0, 1);
  const exact = p * (trail.length - 1);
  const lo = Math.min(trail.length - 1, Math.floor(exact));
  const hi = Math.min(trail.length - 1, lo + 1);
  const frac = exact - lo;
  return {
    x: trail[lo].x + (trail[hi].x - trail[lo].x) * frac,
    y: trail[lo].y + (trail[hi].y - trail[lo].y) * frac,
  };
}

/**
 * Computes the complete 5-phase choreography state at any timestamp:
 *  1. Overview + Cross-fade (0..22% of action): calm 1.0x full screen
 *  2. Arrow Glide (4%..44% of action): Arrow cursor glides to target with tilt
 *  3. Distinct Hover Beat (44%..80%) + Smooth Zoom-In (50%..82%):
 *     Cursor visibly switches to Hover Hand / I-beam, button glows, camera zooms in
 *  4. Click Press Gesture (80%..100%):
 *     Cursor switches to Pressed Click Hand / Glowing Caret + spring rebound + double ripple
 *  5. Hold -> Smooth Pull-Back to 1.0x Overview (last 34% of hold before next step):
 *     Calmly zooms back out to 1.0x before cleanly transitioning to the next screen.
 */
export function sampleTimelineState(timeline, timeMs) {
  const scenes = timeline?.scenes || [];
  if (!scenes.length) return null;

  const outputTimeMs = timeMs;
  timeMs = sourceTimeForOutput(timeMs, timeline.cuts);
  const sceneIndex = sourceSceneAtTime(timeline, timeMs);
  const scene = scenes[sceneIndex];
  const prevScene = sceneIndex > 0 ? scenes[sceneIndex - 1] : null;
  const localMs = Math.max(0, timeMs - scene.startMs);
  const durationMs = Math.max(1, scene.durationMs || 1100);
  const holdMs = Math.max(1, scene.holdMs || 1400);
  const t = clamp(localMs / durationMs, 0, 1);
  const holdT = localMs > durationMs ? clamp((localMs - durationMs) / holdMs, 0, 1) : 0;
  const curve = timeline.easingCurve || EASINGS.smooth;

  const overviewCam = { scale: 1, tx: 0, ty: 0, fx: 0.5, fy: 0.5 };
  const toCam = scene.camera;
  const isResult = scene.kind === 'result';
  const isPan = scene.kind === 'pan';
  const noCursor = isResult || isPan;
  const willZoom = !isResult && toCam.scale > 1.04;
  const hasNext = sceneIndex < scenes.length - 1;

  // Clean cross-fade in 1.0x overview during the opening 22% of the step.
  const rawFade = prevScene ? clamp(t / 0.22, 0, 1) : 1;
  const fadeAlpha = rawFade * rawFade * (3 - 2 * rawFade);

  // Camera zoom-in / hold / pull-back-to-overview curve:
  //  - pan steps glide straight to toCam across t in [0..0.85]
  //  - interactive steps hold 1.0x during cursor travel, push in [0.50..0.82],
  //    then pull out cleanly before the next step.
  let zoomFactor = 0;
  if (willZoom) {
    if (isPan) {
      if (t < 0.85) zoomFactor = cubicBezierEase(t / 0.85, curve);
      else if (hasNext && holdT > 0.66) zoomFactor = 1 - cubicBezierEase((holdT - 0.66) / 0.34, EASINGS.glide);
      else zoomFactor = 1;
    } else if (t < 0.5) {
      zoomFactor = 0;
    } else if (t <= 0.82) {
      zoomFactor = cubicBezierEase((t - 0.5) / 0.32, curve);
    } else if (hasNext && holdT > 0.66) {
      const outP = cubicBezierEase((holdT - 0.66) / 0.34, EASINGS.glide);
      zoomFactor = 1 - outP;
    } else {
      zoomFactor = 1;
    }
  }

  const camera = sampleCameraTrack(timeline.cameraTrack, timeMs) || (zoomFactor > 0.0005
    ? computeCamera(
        0.5 + (toCam.fx - 0.5) * zoomFactor,
        0.5 + (toCam.fy - 0.5) * zoomFactor,
        1 + (toCam.scale - 1) * zoomFactor,
      )
    : overviewCam);

  let cursorPoint = scene.point;
  let cursorScale = 1;
  let cursorTiltDeg = 0;
  let cursorPhase = 'none'; // 'move' | 'hover' | 'click' | 'none'
  let cursorGesture = 'none'; // 'arrow' | 'hover-hand' | 'click-hand' | 'hover-text' | 'click-text' | 'none'
  let cursorOpacity = 1;
  let cursorSpeed = 0;
  const cursorTrail = [];
  let rippleInner = -1;
  let rippleOuter = -1;
  let targetHighlightAlpha = 0;
  const curCfg = timeline.director?.cursor || {};
  const springEnabled = curCfg.springPhysics !== false;
  const blurEnabled = curCfg.motionBlur !== false;
  const hideIdle = curCfg.hideIdle === true;

  if (!noCursor) {
    const gestures = scene.gestures || cursorGesturesForStep(scene.kind || 'click');
    const trail =
      scene.trail && scene.trail.length > 1
        ? scene.trail
        : buildTrail(
            { x: clamp(scene.point.x + 0.16, 0.08, 0.92), y: clamp(scene.point.y + 0.14, 0.08, 0.92) },
            scene.point,
            18,
            0.09,
          );

    if (t < 0.44) {
      // Phase 1: Transition — crisp Arrow glides in 1.0x overview (spring or cubic easing)
      const moveT = clamp((t - 0.04) / 0.4, 0, 1);
      const easeMove = (u) => (springEnabled ? springEase(u) : cubicBezierEase(u, curve));
      const moveE = easeMove(moveT);
      cursorPoint = sampleTrailPoint(trail, moveE, scene.point);
      const dt = 0.03;
      const pPrev = sampleTrailPoint(trail, easeMove(clamp(moveT - dt, 0, 1)), cursorPoint);
      const pNext = sampleTrailPoint(trail, easeMove(clamp(moveT + dt, 0, 1)), cursorPoint);
      const vx = (pNext.x - pPrev.x) / (dt * 2);
      const vy = (pNext.y - pPrev.y) / (dt * 2);
      cursorSpeed = round(Math.hypot(vx, vy), 3);
      cursorTiltDeg = round(clamp(vx * 14 * Math.sin(Math.PI * moveT), -13, 13), 2);
      cursorPhase = 'move';
      cursorGesture = gestures.move;
      if (blurEnabled && cursorSpeed > 0.3 && moveT > 0.04) {
        const ghosts = [
          { off: 0.035, alpha: 0.24 },
          { off: 0.07, alpha: 0.14 },
          { off: 0.105, alpha: 0.07 },
        ];
        for (const g of ghosts) {
          const gp = sampleTrailPoint(trail, easeMove(Math.max(0, moveT - g.off)), cursorPoint);
          cursorTrail.push({ ...projectPoint(gp, camera), alpha: g.alpha });
        }
      }
    } else if (t < 0.8) {
      // Phase 2: Dedicated Hover Beat (~35% of action!) — visibly shows Hover Hand / I-beam
      cursorPoint = scene.point;
      cursorTiltDeg = 0;
      cursorPhase = 'hover';
      cursorGesture = gestures.hover;
      const hoverRamp = clamp((t - 0.44) / 0.14, 0, 1);
      targetHighlightAlpha = round(hoverRamp * 0.78, 3);
    } else if (t < 0.98) {
      // Phase 3: Click Gesture — Pressed/Tapping Finger Hand or Glowing Active Caret
      cursorPoint = scene.point;
      cursorTiltDeg = 0;
      cursorPhase = 'click';
      cursorGesture = gestures.click;
      if (t < 0.9) {
        const p = (t - 0.8) / 0.1;
        cursorScale = round(1 - 0.18 * Math.sin((p * Math.PI) / 2), 4);
      } else {
        const p = (t - 0.9) / 0.08;
        cursorScale = round(0.82 + 0.18 * p + Math.sin(p * Math.PI) * 0.05, 4);
      }
      const clickFlash = Math.sin(((t - 0.8) / 0.18) * Math.PI) * 0.28;
      targetHighlightAlpha = round(clamp(0.78 + clickFlash, 0, 1), 3);
    } else {
      // Phase 4 & 5: Rest in Hover state during focused hold, then switch back to Arrow when pulling out
      cursorPoint = scene.point;
      cursorTiltDeg = 0;
      if (hasNext && holdT > 0.72) {
        cursorPhase = 'move';
        cursorGesture = gestures.move;
        targetHighlightAlpha = round(clamp((1 - (holdT - 0.72) / 0.28) * 0.72, 0, 1), 3);
        if (hideIdle) cursorOpacity = round(clamp((holdT - 0.72) / 0.15, 0, 1), 3);
      } else {
        cursorPhase = 'hover';
        cursorGesture = gestures.hover;
        targetHighlightAlpha = 0.72;
        if (hideIdle && holdT > 0.25) {
          cursorOpacity = round(clamp(1 - (holdT - 0.25) / 0.2, 0, 1), 3);
        }
      }
    }

    // Double concentric ripple at click impact (t = 0.82).
    const impactMs = durationMs * 0.82;
    if (localMs >= impactMs) {
      const sinceImpact = localMs - impactMs;
      if (sinceImpact < 460) rippleInner = round(sinceImpact / 460, 4);
      if (sinceImpact >= 60 && sinceImpact < 760) rippleOuter = round((sinceImpact - 60) / 700, 4);
    }
  }

  let targetRectStage = null;
  if (scene.nRect && !noCursor) {
    targetRectStage = {
      x: round(camera.tx + camera.scale * scene.nRect.x, 5),
      y: round(camera.ty + camera.scale * scene.nRect.y, 5),
      w: round(scene.nRect.w * camera.scale, 5),
      h: round(scene.nRect.h * camera.scale, 5),
    };
  }

  let sceneTransition = null;
  const stDef = scene.sceneTransition;
  if (prevScene && stDef && stDef.type !== 'cut' && stDef.durationMs > 0 && localMs < stDef.durationMs) {
    const rawP = clamp(localMs / stDef.durationMs, 0, 1);
    const easedP = stDef.easing === 'linear'
      ? rawP
      : stDef.easing === 'spring'
        ? clamp(springEase(rawP, 110, 19), 0, 1.06)
        : rawP * rawP * (3 - 2 * rawP);
    sceneTransition = {
      active: true,
      type: stDef.type,
      durationMs: stDef.durationMs,
      ...(stDef.direction ? { direction: stDef.direction } : {}),
      rawProgress: round(rawP, 4),
      progress: round(easedP, 4),
      prevSceneIndex: sceneIndex - 1,
    };
  }

  return {
    sceneIndex,
    sourceTimeMs: timeMs,
    outputTimeMs,
    prevIndex: prevScene ? sceneIndex - 1 : -1,
    scene,
    transition: scene.transition || 'focus',
    sceneTransition,
    t: round(t, 4),
    holdT: round(holdT, 4),
    camera,
    fadeAlpha: round(fadeAlpha, 4),
    showCursor: !noCursor,
    cursorPhase,
    cursorKind: cursorGesture,
    cursorGesture,
    cursorPoint,
    cursorStage: projectPoint(cursorPoint, camera),
    targetStage: projectPoint(scene.point, camera),
    targetRectStage,
    targetHighlightAlpha,
    cursorScale,
    cursorTiltDeg,
    cursorOpacity,
    cursorSpeed,
    cursorTrail,
    rippleProgress: rippleInner,
    rippleInner,
    rippleOuter,
    hotspotVisible: !noCursor && t >= 0.44,
  };
}
