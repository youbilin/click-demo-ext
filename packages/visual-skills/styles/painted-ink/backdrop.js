/* Painted Ink — Hand-painted watercolor washes, warm paper fiber grain & 8fps boiling border */
import { paperGrain, watercolorWash, inkRect } from 'cv/kit';

export function drawBackdrop(canvas, timeMs = 0, ctx = {}) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const ground = ctx?.style?.activeGround || { bg: '#F6F1E4', accent: '#C84B31', line: '#C8BEA8', ink: '#1E242B' };
  const dark = ctx?.groundVariant === 'contrast';

  paperGrain(g, W, H, {
    baseColor: ground.bg,
    fiberColor: dark ? '#3D557D' : '#C8BEA8',
    opacity: dark ? 0.24 : 0.42,
    seed: 777,
  });

  // Soft watercolor washes in opposite corners (isolated deterministic seeds)
  watercolorWash(g, [
    { x: W * 0.02, y: H * 0.04 },
    { x: W * 0.34, y: H * 0.02 },
    { x: W * 0.28, y: H * 0.30 },
    { x: W * 0.04, y: H * 0.26 },
  ], {
    elementKey: 'bg-wash-tl',
    color: dark ? '#3D557D' : '#E9B949',
    alpha: dark ? 0.22 : 0.16,
    layers: 3,
    spread: 18,
  });

  watercolorWash(g, [
    { x: W * 0.72, y: H * 0.68 },
    { x: W * 0.98, y: H * 0.64 },
    { x: W * 0.96, y: H * 0.96 },
    { x: W * 0.68, y: H * 0.92 },
  ], {
    elementKey: 'bg-wash-br',
    color: ground.accent,
    alpha: dark ? 0.16 : 0.12,
    layers: 3,
    spread: 18,
  });

  // Delicate 8fps boiling hand-inked outer frame
  const m = Math.round(Math.min(W, H) * 0.028);
  inkRect(g, m, m, W - m * 2, H - m * 2, {
    elementKey: 'bg-frame',
    timeMs,
    fps: 8,
    color: dark ? 'rgba(246, 241, 228, 0.22)' : 'rgba(30, 36, 43, 0.18)',
    width: 1.6,
    wobble: 1.4,
    overshoot: 4,
    doublePass: false,
  });
}
