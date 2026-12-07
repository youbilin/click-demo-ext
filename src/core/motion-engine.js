/**
 * Computes clamped CSS transform origin percentages and zoom scale for Screen-Studio-like click focus.
 * TODO(P1): Add cubic-bezier cursor spline interpolation and spring easing curves.
 */
export function computeZoomKeyframe(clickPoint, viewport, scale = 1.6) {
  const width = Math.max(1, viewport?.width ?? 1280);
  const height = Math.max(1, viewport?.height ?? 720);
  const clampedScale = Math.min(3.0, Math.max(1.0, scale));

  const rawX = (clickPoint.x / width) * 100;
  const rawY = (clickPoint.y / height) * 100;

  return {
    originXPercent: Number(Math.min(100, Math.max(0, rawX)).toFixed(2)),
    originYPercent: Number(Math.min(100, Math.max(0, rawY)).toFixed(2)),
    scale: clampedScale,
    durationMs: 450,
  };
}
