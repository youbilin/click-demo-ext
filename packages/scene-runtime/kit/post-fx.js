/**
 * ClickVideo Motion Kit — Deterministic Post-Processing FX.
 * Film grain (subtle, seeded), vignette, and brief hard-cut RGB/slice glitch (auto-disabled during transitions).
 */

import { clamp01, seededRandom } from './choreo.js';

const grainCache = new Map();

function getGrainPattern(tileSize = 128, seed = 42) {
  const key = `${tileSize}:${seed}`;
  if (grainCache.has(key)) return grainCache.get(key);
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = tileSize;
  c.height = tileSize;
  const gctx = c.getContext('2d');
  const img = gctx.createImageData(tileSize, tileSize);
  const data = img.data;
  for (let i = 0; i < tileSize * tileSize; i += 1) {
    const v = Math.floor(seededRandom(seed, i) * 256);
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  gctx.putImageData(img, 0, 0);
  grainCache.set(key, c);
  return c;
}

/**
 * Applies deterministic film grain, subtle vignette, and optional hard-cut micro RGB/slice glitch.
 */
export function applyPostFx(ctx, timeMs, {
  grain = 0.03,
  vignette = 0.16,
  hardCutGlitchMs = 0,
  transitionActive = false,
  frameIndex = 0,
  seed = 101,
} = {}) {
  if (!ctx || !ctx.canvas) return;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  if (W <= 0 || H <= 0) return;

  const t = Math.max(0, Number(timeMs) || 0);

  // 1. Optional hard-cut opening slice & RGB offset (auto-off during transitions)
  if (!transitionActive && hardCutGlitchMs > 0 && t < hardCutGlitchMs) {
    const intensity = clamp01(1 - t / hardCutGlitchMs);
    const step = Math.floor(t / 28);
    const sliceCount = 3 + Math.floor(seededRandom(seed + 7, step) * 3);
    ctx.save();
    for (let i = 0; i < sliceCount; i += 1) {
      const sy = Math.floor(seededRandom(seed + 19, step * 11 + i) * H);
      const sh = Math.max(6, Math.floor(H * (0.015 + seededRandom(seed + 23, step * 11 + i) * 0.055)));
      const dx = (seededRandom(seed + 31, step * 11 + i) - 0.5) * W * 0.03 * intensity;
      ctx.drawImage(ctx.canvas, 0, sy, W, sh, dx, sy, W, sh);
    }
    // Subtle cyan/red edge accent flash
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = `rgba(56, 189, 248, ${(0.09 * intensity).toFixed(3)})`;
    ctx.fillRect(0, 0, W, Math.max(4, Math.round(H * 0.008)));
    ctx.fillStyle = `rgba(244, 63, 94, ${(0.08 * intensity).toFixed(3)})`;
    ctx.fillRect(0, H - Math.max(4, Math.round(H * 0.008)), W, Math.max(4, Math.round(H * 0.008)));
    ctx.restore();
  }

  // 2. Subtle vignette
  if (vignette > 0.001) {
    ctx.save();
    const cx = W / 2;
    const cy = H / 2;
    const outerR = Math.hypot(cx, cy);
    const grad = ctx.createRadialGradient(cx, cy, outerR * 0.42, cx, cy, outerR);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, `rgba(0,0,0,${clamp01(vignette).toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // 3. Deterministic subtle film grain (source-over with fixed tile origin for 100% byte-exact compositor determinism)
  if (grain > 0.001) {
    const tile = getGrainPattern(128, seed);
    if (tile) {
      ctx.save();
      ctx.globalAlpha = clamp01(grain * 0.75);
      const pattern = ctx.createPattern(tile, 'repeat');
      if (pattern) {
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    }
  }
}
