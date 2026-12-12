/**
 * ClickVideo Motion Kit — Deterministic Hand-Painted Watercolor & Boiling Ink Engine.
 * 100% MIT, pure Canvas 2D, zero p5/global mutation, SwiftShader-friendly.
 *
 * Key artistic invariants:
 * - Isolated per-element `boilSeed(elementKey, timeMs, fps = 8)` so moving foreground
 *   elements NEVER disturb background jitter seeds.
 * - Multi-layered watercolor wash with pigment edge pooling.
 * - Explicit `globalCompositeOperation = 'lighter'` for additive glows (never muddy green).
 */

import { clamp01, hash, lerp, safeRadius, seededRandom, smoothstep } from './choreo.js';

const paperCache = new Map();

/**
 * Computes an isolated deterministic seed for a single drawing element at 8fps boiling cadence.
 */
export function boilSeed(elementKey, timeMs = 0, fps = 8) {
  const step = Math.floor(Math.max(0, Number(timeMs) || 0) / (1000 / Math.max(1, fps)));
  return (hash(`ink:${elementKey}`) ^ Math.imul(step + 1, 0x9e3779b1)) >>> 0;
}

function jitterPoint(x, y, seed, idx, amp) {
  const dx = (seededRandom(seed, idx * 2) - 0.5) * 2 * amp;
  const dy = (seededRandom(seed, idx * 2 + 1) - 0.5) * 2 * amp;
  return { x: x + dx, y: y + dy };
}

/**
 * Draws an organic boiling ink line with subtle wobble, slight endpoint overshoot, and double-pass ink weight.
 */
export function inkLine(ctx, x1, y1, x2, y2, {
  elementKey = 'line',
  timeMs = 0,
  fps = 8,
  color = '#1e242b',
  width = 2.6,
  wobble = 1.6,
  overshoot = 3.5,
  progress = 1,
  doublePass = true,
} = {}) {
  const p = clamp01(progress);
  if (!ctx || p <= 0.001) return;
  const seed = boilSeed(elementKey, timeMs, fps);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.5) return;
  const ux = dx / dist;
  const uy = dy / dist;

  const sx = x1 - ux * overshoot * p;
  const sy = y1 - uy * overshoot * p;
  const ex = lerp(x1, x2, p) + ux * overshoot * p;
  const ey = lerp(y1, y2, p) + uy * overshoot * p;

  const segs = Math.max(4, Math.min(28, Math.round((dist * p) / 28)));
  const passes = doublePass ? 2 : 1;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let pass = 0; pass < passes; pass += 1) {
    const passSeed = (seed ^ (pass * 0x517cc1b7)) >>> 0;
    ctx.lineWidth = pass === 0 ? width : Math.max(0.8, width * 0.55);
    ctx.globalAlpha = pass === 0 ? 0.92 : 0.42;
    ctx.beginPath();
    for (let i = 0; i <= segs; i += 1) {
      const f = i / segs;
      const bx = lerp(sx, ex, f);
      const by = lerp(sy, ey, f);
      const endTaper = Math.sin(Math.PI * f);
      const pt = jitterPoint(bx, by, passSeed, i, wobble * (0.35 + 0.65 * endTaper));
      if (i === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Draws an organic hand-inked rectangle (each edge isolated with slight corner overshoot).
 */
export function inkRect(ctx, x, y, w, h, opts = {}) {
  const { elementKey = 'rect', progress = 1 } = opts;
  const p = clamp01(progress);
  if (!ctx || p <= 0.001) return;
  const edgeP = (idx) => clamp01(p * 4 - idx);
  inkLine(ctx, x, y, x + w, y, { ...opts, elementKey: `${elementKey}:top`, progress: edgeP(0) });
  inkLine(ctx, x + w, y, x + w, y + h, { ...opts, elementKey: `${elementKey}:right`, progress: edgeP(1) });
  inkLine(ctx, x + w, y + h, x, y + h, { ...opts, elementKey: `${elementKey}:bottom`, progress: edgeP(2) });
  inkLine(ctx, x, y + h, x, y, { ...opts, elementKey: `${elementKey}:left`, progress: edgeP(3) });
}

/**
 * Draws a boiling hand-inked circle/ellipse with slight organic closure overlap.
 */
export function inkCircle(ctx, cx, cy, radius, {
  elementKey = 'circle',
  timeMs = 0,
  fps = 8,
  color = '#1e242b',
  width = 2.6,
  wobble = 2.0,
  progress = 1,
  rx,
  ry,
  startAngle = -Math.PI * 0.55,
} = {}) {
  const p = clamp01(progress);
  const radX = safeRadius(rx ?? radius);
  const radY = safeRadius(ry ?? radius);
  if (!ctx || p <= 0.001 || radX <= 0 || radY <= 0) return;
  const seed = boilSeed(elementKey, timeMs, fps);
  const steps = Math.max(16, Math.min(64, Math.round(Math.max(radX, radY) * 0.45)));
  const totalSweep = Math.PI * 2.07 * p;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.92;
  ctx.beginPath();
  for (let i = 0; i <= steps; i += 1) {
    const f = i / steps;
    const angle = startAngle + totalSweep * f;
    const radialJitter = (seededRandom(seed, i) - 0.5) * 2 * wobble;
    const px = cx + Math.cos(angle) * (radX + radialJitter);
    const py = cy + Math.sin(angle) * (radY + radialJitter);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws a boiling hand-inked polyline path.
 */
export function inkPath(ctx, points, opts = {}) {
  if (!ctx || !Array.isArray(points) || points.length < 2) return;
  const p = clamp01(opts.progress ?? 1);
  if (p <= 0.001) return;
  const totalSegs = points.length - 1;
  const scaled = p * totalSegs;
  for (let i = 0; i < totalSegs; i += 1) {
    const segP = clamp01(scaled - i);
    if (segP <= 0) break;
    inkLine(ctx, points[i].x, points[i].y, points[i + 1].x, points[i + 1].y, {
      ...opts,
      elementKey: `${opts.elementKey || 'path'}:${i}`,
      overshoot: i === totalSegs - 1 ? (opts.overshoot ?? 2) : 0.8,
      progress: segP,
    });
  }
}

/**
 * Draws a hand-inked arrow with curved shaft and organic V-head.
 */
export function inkArrow(ctx, x1, y1, x2, y2, opts = {}) {
  const p = clamp01(opts.progress ?? 1);
  if (!ctx || p <= 0.001) return;
  const shaftP = clamp01(p / 0.82);
  const headP = clamp01((p - 0.72) / 0.28);
  inkLine(ctx, x1, y1, x2, y2, { ...opts, elementKey: `${opts.elementKey || 'arrow'}:shaft`, progress: shaftP, overshoot: 1.5 });
  if (headP > 0.01) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = opts.headSize ?? Math.max(12, (opts.width || 2.6) * 5.2);
    const a1 = angle - 0.48;
    const a2 = angle + 0.48;
    inkLine(ctx, x2, y2, x2 - Math.cos(a1) * headLen, y2 - Math.sin(a1) * headLen, {
      ...opts, elementKey: `${opts.elementKey || 'arrow'}:h1`, progress: headP, overshoot: 1,
    });
    inkLine(ctx, x2, y2, x2 - Math.cos(a2) * headLen, y2 - Math.sin(a2) * headLen, {
      ...opts, elementKey: `${opts.elementKey || 'arrow'}:h2`, progress: headP, overshoot: 1,
    });
  }
}

/**
 * Multi-layered deterministic watercolor wash with pigment edge pooling.
 */
export function watercolorWash(ctx, points, {
  elementKey = 'wash',
  color = '#d97757',
  alpha = 0.24,
  layers = 4,
  spread = 7,
  edgePool = 0.16,
  progress = 1,
} = {}) {
  const p = smoothstep(clamp01(progress));
  if (!ctx || !Array.isArray(points) || points.length < 3 || p <= 0.001) return;
  const baseSeed = hash(`wash:${elementKey}`);
  const cx = points.reduce((s, pt) => s + pt.x, 0) / points.length;
  const cy = points.reduce((s, pt) => s + pt.y, 0) / points.length;

  ctx.save();
  for (let layer = 0; layer < layers; layer += 1) {
    const layerSeed = (baseSeed ^ Math.imul(layer + 1, 0x27d4eb2d)) >>> 0;
    const layerScale = lerp(0.92, 1.04, layer / Math.max(1, layers - 1)) * p;
    ctx.beginPath();
    const displaced = points.map((pt, idx) => {
      const rx = cx + (pt.x - cx) * layerScale;
      const ry = cy + (pt.y - cy) * layerScale;
      return jitterPoint(rx, ry, layerSeed, idx, spread * (0.6 + 0.4 * layer / layers));
    });
    // Smooth quadratic spline around polygon
    const n = displaced.length;
    const startMid = { x: (displaced[n - 1].x + displaced[0].x) / 2, y: (displaced[n - 1].y + displaced[0].y) / 2 };
    ctx.moveTo(startMid.x, startMid.y);
    for (let i = 0; i < n; i += 1) {
      const curr = displaced[i];
      const next = displaced[(i + 1) % n];
      ctx.quadraticCurveTo(curr.x, curr.y, (curr.x + next.x) / 2, (curr.y + next.y) / 2);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.globalAlpha = (alpha / layers) * 1.45 * p;
    ctx.fill();

    // Subtle dried watercolor pigment edge
    if (layer === layers - 1 && edgePool > 0) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.globalAlpha = edgePool * p;
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Generates and caches a warm deterministic paper grain overlay canvas.
 */
export function paperGrain(ctx, width, height, {
  baseColor = '#f6f1e4',
  fiberColor = '#cfc3aa',
  opacity = 0.32,
  seed = 777,
} = {}) {
  if (!ctx || width <= 0 || height <= 0) return;
  const tileSize = 256;
  const key = `${tileSize}:${baseColor}:${fiberColor}:${seed}`;
  let tile = paperCache.get(key);
  if (!tile && typeof document !== 'undefined') {
    tile = document.createElement('canvas');
    tile.width = tileSize;
    tile.height = tileSize;
    const tctx = tile.getContext('2d');
    tctx.fillStyle = baseColor;
    tctx.fillRect(0, 0, tileSize, tileSize);

    // Paper pulp speckles
    for (let i = 0; i < 650; i += 1) {
      const x = seededRandom(seed, i * 4) * tileSize;
      const y = seededRandom(seed, i * 4 + 1) * tileSize;
      const r = 0.6 + seededRandom(seed, i * 4 + 2) * 1.6;
      tctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.35)' : fiberColor;
      tctx.globalAlpha = 0.08 + seededRandom(seed, i * 4 + 3) * 0.14;
      tctx.beginPath();
      tctx.arc(x, y, r, 0, Math.PI * 2);
      tctx.fill();
    }
    // Delicate paper fibers
    tctx.strokeStyle = fiberColor;
    tctx.lineWidth = 0.7;
    for (let i = 0; i < 90; i += 1) {
      const x = seededRandom(seed + 13, i * 4) * tileSize;
      const y = seededRandom(seed + 13, i * 4 + 1) * tileSize;
      const angle = seededRandom(seed + 13, i * 4 + 2) * Math.PI * 2;
      const len = 5 + seededRandom(seed + 13, i * 4 + 3) * 14;
      tctx.globalAlpha = 0.12;
      tctx.beginPath();
      tctx.moveTo(x, y);
      tctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
      tctx.stroke();
    }
    paperCache.set(key, tile);
  }
  ctx.save();
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, width, height);
  if (tile) {
    ctx.globalAlpha = clamp01(opacity);
    const pattern = ctx.createPattern(tile, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, width, height);
    }
  }
  ctx.restore();
}

/**
 * Explicit additive light glow ('lighter') so warm & cool lights combine cleanly without muddy pigment mixing.
 */
export function additiveGlow(ctx, x, y, radius, color = '#fbbf24', alpha = 0.45) {
  const r = safeRadius(radius);
  if (!ctx || r <= 0 || alpha <= 0.001) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
  grad.addColorStop(0, color);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = clamp01(alpha);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Hand-drawn emphasis/callout micro-symbols: 'circle' | 'underline' | 'spark' | 'exclaim'.
 */
export function inkEmphasis(ctx, kind, x, y, size, progress = 1, opts = {}) {
  const p = clamp01(progress);
  if (!ctx || p <= 0.001) return;
  const color = opts.color || '#c84b31';
  const base = { ...opts, color, progress: p };
  if (kind === 'circle') {
    inkCircle(ctx, x, y, size, { ...base, rx: size * 1.45, ry: size * 0.68, elementKey: opts.elementKey || 'em-circle' });
  } else if (kind === 'underline') {
    const pts = Array.from({ length: 7 }, (_, i) => ({
      x: x - size + (i / 6) * size * 2,
      y: y + Math.sin(i * 1.6) * Math.max(2.5, size * 0.06),
    }));
    inkPath(ctx, pts, { ...base, elementKey: opts.elementKey || 'em-underline' });
  } else if (kind === 'spark') {
    const rays = 5;
    for (let i = 0; i < rays; i += 1) {
      const a = -Math.PI * 0.85 + (i / (rays - 1)) * Math.PI * 0.7;
      const r0 = size * 0.42;
      const r1 = size * (0.85 + (i % 2) * 0.25);
      inkLine(ctx, x + Math.cos(a) * r0, y + Math.sin(a) * r0, x + Math.cos(a) * r1, y + Math.sin(a) * r1, {
        ...base, elementKey: `${opts.elementKey || 'em-spark'}:${i}`, overshoot: 1,
      });
    }
  } else if (kind === 'exclaim') {
    inkLine(ctx, x, y - size * 0.75, x, y + size * 0.15, { ...base, elementKey: `${opts.elementKey || 'em-exc'}:bar`, width: (opts.width || 3) * 1.2 });
    inkCircle(ctx, x, y + size * 0.55, Math.max(2.5, size * 0.12), { ...base, elementKey: `${opts.elementKey || 'em-exc'}:dot` });
  }
}
