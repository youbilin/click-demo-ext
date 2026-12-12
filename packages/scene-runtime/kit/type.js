/**
 * ClickVideo Motion Kit — Kinetic Typography Primitives.
 * Supports masked reveals, word/grapheme drops, odometer counters, shader text windows,
 * scrolling ticker tapes, editorial highlight sweeps, and schematic redacted blocks.
 */

import { clamp01, easeOutExpo, lerp, seededRandom, smoothstep, springPreset } from './choreo.js';

const CJK_RE = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;

/** Splits mixed CJK / Latin text into natural animation units (words for Latin, chars/pairs for CJK). */
export function splitTextUnits(text, { mode = 'auto' } = {}) {
  const raw = String(text ?? '');
  if (!raw) return [];
  if (mode === 'chars') return Array.from(raw);
  if (mode === 'words') return raw.split(/(\s+)/).filter((s) => s.length > 0);
  const units = [];
  let buf = '';
  for (const ch of Array.from(raw)) {
    if (CJK_RE.test(ch)) {
      if (buf) { units.push(buf); buf = ''; }
      units.push(ch);
    } else if (/\s/.test(ch)) {
      if (buf) { units.push(buf); buf = ''; }
      units.push(ch);
    } else {
      buf += ch;
    }
  }
  if (buf) units.push(buf);
  return units;
}

/**
 * Masked clip-shell line reveal (superior to bare opacity fade).
 * Wraps or animates `.cv-mask-line` children inside `el`.
 */
export function maskRevealLines(el, progress, { direction = 'up', staggerRatio = 0.14, distancePct = 108 } = {}) {
  if (!el) return;
  const children = el.querySelectorAll('.cv-mask-inner');
  const targets = children.length ? [...children] : [el];
  const p = clamp01(progress);
  const span = Math.max(0.25, 1 - staggerRatio * Math.max(0, targets.length - 1));

  targets.forEach((node, index) => {
    const local = clamp01((p - index * staggerRatio) / span);
    const eased = easeOutExpo(local);
    const offset = (1 - eased) * distancePct;
    const tx = direction === 'left' ? `${offset.toFixed(2)}%` : direction === 'right' ? `${(-offset).toFixed(2)}%` : '0%';
    const ty = direction === 'up' ? `${offset.toFixed(2)}%` : direction === 'down' ? `${(-offset).toFixed(2)}%` : '0%';
    node.style.display = node.style.display || 'inline-block';
    node.style.transform = `translate3d(${tx}, ${ty}, 0)`;
    node.style.opacity = clamp01(local * 1.8).toFixed(4);
  });
}

/**
 * Canvas 2D spring drop word / headline with optional emphasized keyword coloring.
 */
export function dropWord(ctx, text, x, y, {
  timeMs = 0,
  delayMs = 0,
  staggerMs = 45,
  preset = 'punch-slam',
  font = '900 72px "Anton", "Noto Sans SC", sans-serif',
  color = '#f6f8fc',
  accentColor = '#ddf53d',
  accentWords = [],
  dropPx = 46,
  align = 'left',
  baseline = 'alphabetic',
  maxWidth = Infinity,
} = {}) {
  if (!ctx || !text) return { width: 0 };
  ctx.save();
  ctx.font = font;
  ctx.textBaseline = baseline;
  const units = splitTextUnits(text);
  const accentSet = new Set((accentWords || []).map((w) => String(w).toLowerCase()));
  const widths = units.map((u) => ctx.measureText(u).width);
  const totalWidth = widths.reduce((sum, w) => sum + w, 0);
  const scaleX = Number.isFinite(maxWidth) && totalWidth > maxWidth ? maxWidth / totalWidth : 1;

  let cursorX = x;
  if (align === 'center') cursorX = x - (totalWidth * scaleX) / 2;
  else if (align === 'right') cursorX = x - totalWidth * scaleX;

  let unitIdx = 0;
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    const w = widths[i] * scaleX;
    if (!/\s+/.test(unit)) {
      const s = springPreset(timeMs, preset, delayMs + unitIdx * staggerMs);
      const alpha = clamp01(s * 1.4);
      const dy = (1 - s) * dropPx;
      const sc = lerp(0.92, 1, clamp01(s));
      const clean = unit.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
      const isAccent = accentSet.has(clean) || accentSet.has(unit.toLowerCase());
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.fillStyle = isAccent ? accentColor : color;
      ctx.translate(cursorX + w / 2, y + dy);
      ctx.scale(scaleX * sc, sc);
      ctx.textAlign = 'center';
      ctx.fillText(unit, 0, 0);
      ctx.restore();
      unitIdx += 1;
    }
    cursorX += w;
  }
  ctx.restore();
  return { width: totalWidth * scaleX };
}

/**
 * Applies a deterministic per-character/unit transform to child `.cv-unit` spans.
 */
export function lettersTransform(el, timeMs, fn) {
  if (!el || typeof fn !== 'function') return;
  let spans = el.querySelectorAll('.cv-unit');
  if (!spans.length) {
    const units = splitTextUnits(el.textContent || '');
    el.textContent = '';
    for (const unit of units) {
      const span = document.createElement('span');
      span.className = 'cv-unit';
      span.style.display = 'inline-block';
      span.style.whiteSpace = 'pre';
      span.textContent = unit;
      el.append(span);
    }
    spans = el.querySelectorAll('.cv-unit');
  }
  const total = spans.length;
  spans.forEach((span, index) => fn(span, index, total, timeMs));
}

/**
 * Mechanical odometer rolling counter — animates individual digits vertically inside `el`.
 */
export function odometerValue(el, from, to, progress, {
  prefix = '',
  suffix = '',
  decimals = 0,
  comma = true,
} = {}) {
  if (!el) return '';
  const p = clamp01(progress);
  const eased = easeOutExpo(p);
  const value = lerp(Number(from) || 0, Number(to) || 0, eased);
  const formatted = formatNumeric(value, { decimals, comma });
  const text = `${prefix}${formatted}${suffix}`;

  // Build deterministic vertical digit drums once when DOM element supports it
  if (typeof document !== 'undefined' && el.nodeType === 1) {
    const chars = Array.from(text);
    const key = `odo:${chars.length}:${prefix}:${suffix}`;
    if (el.dataset.odoKey !== key) {
      el.dataset.odoKey = key;
      el.style.display = 'inline-flex';
      el.style.alignItems = 'baseline';
      el.style.fontVariantNumeric = 'tabular-nums';
      el.replaceChildren();
      for (let i = 0; i < chars.length; i += 1) {
        const slot = document.createElement('span');
        slot.className = 'cv-odo-slot';
        slot.style.display = 'inline-block';
        slot.style.overflow = 'hidden';
        slot.style.height = '1.08em';
        slot.style.lineHeight = '1.08em';
        slot.style.verticalAlign = 'baseline';
        const inner = document.createElement('span');
        inner.className = 'cv-odo-char';
        inner.style.display = 'inline-block';
        slot.append(inner);
        el.append(slot);
      }
    }
    const inners = el.querySelectorAll('.cv-odo-char');
    const fracCarry = (value * (10 ** decimals)) % 1;
    chars.forEach((ch, idx) => {
      const inner = inners[idx];
      if (!inner) return;
      inner.textContent = ch;
      if (/\d/.test(ch) && p > 0.01 && p < 0.995) {
        const jitter = Math.round((1 - p) * Math.sin(fracCarry * Math.PI * 2 + idx * 1.1) * 14);
        inner.style.transform = `translateY(${jitter}%)`;
      } else {
        inner.style.transform = 'translateY(0%)';
      }
    });
  } else {
    el.textContent = text;
  }
  return text;
}

function formatNumeric(value, { decimals = 0, comma = true } = {}) {
  const fixed = Number(value).toFixed(Math.max(0, Math.min(6, Number(decimals) || 0)));
  if (!comma) return fixed;
  const [intPart, decPart] = fixed.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${withCommas}.${decPart}` : withCommas;
}

/**
 * Masks `sourceCanvas` (e.g. a Three.js liquid/aurora shader) through arbitrary typography/shape mask.
 */
export function texWindow(ctx, drawMaskFn, sourceCanvas, { x = 0, y = 0, w, h } = {}) {
  if (!ctx || !sourceCanvas || typeof drawMaskFn !== 'function') return;
  const width = w || ctx.canvas.width;
  const height = h || ctx.canvas.height;
  const scratch = texWindow._scratch || (typeof document !== 'undefined' ? document.createElement('canvas') : null);
  if (!scratch) return;
  texWindow._scratch = scratch;
  if (scratch.width !== width || scratch.height !== height) {
    scratch.width = width;
    scratch.height = height;
  }
  const sctx = scratch.getContext('2d');
  sctx.clearRect(0, 0, width, height);
  sctx.save();
  drawMaskFn(sctx);
  sctx.globalCompositeOperation = 'source-in';
  sctx.drawImage(sourceCanvas, 0, 0, width, height);
  sctx.restore();
  ctx.drawImage(scratch, x, y, width, height);
}

/**
 * Diagonal scrolling kinetic banner tape for chapter transitions and high-energy punctuation.
 */
export function scrollingTape(ctx, timeMs, {
  y = 0.5,
  angleDeg = -4,
  bg = '#ddf53d',
  fg = '#0e0f0e',
  words = ['CLICKVIDEO', 'MOTION KIT', '60FPS'],
  speed = 160,
  heightPx = 56,
  separator = ' ✦ ',
  font = '900 28px "Anton", "Inter", "Noto Sans SC", sans-serif',
  alpha = 1,
} = {}) {
  if (!ctx) return;
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const centerY = y <= 1 ? H * y : y;
  const bandW = Math.hypot(W, H) * 1.4;
  const phrase = (Array.isArray(words) && words.length ? words : ['CLICKVIDEO']).join(separator) + separator;

  ctx.save();
  ctx.globalAlpha *= clamp01(alpha);
  ctx.translate(W / 2, centerY);
  ctx.rotate((angleDeg * Math.PI) / 180);

  ctx.fillStyle = bg;
  ctx.fillRect(-bandW / 2, -heightPx / 2, bandW, heightPx);

  ctx.font = font;
  ctx.fillStyle = fg;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const phraseW = Math.max(40, ctx.measureText(phrase).width);
  const shift = (((Number(timeMs) || 0) / 1000) * speed) % phraseW;

  for (let drawX = -bandW / 2 - shift; drawX < bandW / 2; drawX += phraseW) {
    ctx.fillText(phrase, drawX, 1);
  }
  ctx.restore();
}

/**
 * Editorial marker sweep / neon underline / pill highlight.
 */
export function highlightSweep(el, progress, {
  mode = 'marker',
  color = 'var(--cv-mark, #e6df68)',
  textColor = '',
} = {}) {
  if (!el) return;
  const p = smoothstep(clamp01(progress));
  const pct = (p * 100).toFixed(2);
  if (mode === 'underline') {
    el.style.backgroundImage = `linear-gradient(${color}, ${color})`;
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundPosition = '0 92%';
    el.style.backgroundSize = `${pct}% 0.16em`;
  } else if (mode === 'pill') {
    el.style.backgroundImage = `linear-gradient(90deg, ${color} ${pct}%, transparent ${pct}%)`;
    el.style.borderRadius = '0.32em';
    el.style.padding = '0.04em 0.28em';
    if (textColor && p > 0.45) el.style.color = textColor;
  } else {
    // marker
    el.style.backgroundImage = `linear-gradient(100deg, ${color} ${pct}%, transparent ${pct}%)`;
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundPosition = '0 72%';
    el.style.backgroundSize = '100% 0.48em';
    el.style.padding = '0 0.08em';
  }
}

/**
 * Schematic placeholder bar block (enforces "never fabricate fake data").
 */
export function redactedBlock(ctx, x, y, w, h, seed = 1, color = 'rgba(148, 163, 184, 0.28)', { lines = 3, radius = 4 } = {}) {
  if (!ctx || w <= 0 || h <= 0) return;
  ctx.save();
  ctx.fillStyle = color;
  const count = Math.max(1, Math.trunc(lines));
  const gap = Math.max(4, h * 0.22);
  const barH = Math.max(4, (h - gap * (count - 1)) / count);
  for (let i = 0; i < count; i += 1) {
    const ratio = i === count - 1 ? lerp(0.38, 0.72, seededRandom(seed, i)) : lerp(0.74, 1.0, seededRandom(seed, i));
    const bw = Math.max(8, w * ratio);
    const by = y + i * (barH + gap);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, by, bw, barH, Math.min(radius, barH / 2));
    else ctx.rect(x, by, bw, barH);
    ctx.fill();
  }
  ctx.restore();
}
