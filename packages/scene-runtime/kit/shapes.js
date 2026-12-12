/**
 * ClickVideo Motion Kit — SVG Stroke Drawing, Offline Lucide Icons, Leader Threads & HUD / TraceBar.
 */

import { clamp01, easeOutExpo, lerp } from './choreo.js';
import { iconSvg as bundleIconSvg, hasIcon, listIcons } from '../dist/lucide-icons.js';

export { hasIcon, listIcons };

export function iconSvg(name, opts = {}) {
  return bundleIconSvg(name, opts);
}

/**
 * Deterministic SVG stroke-dashoffset reveal using path.getTotalLength().
 */
export function svgStrokeDraw(pathEl, progress, { reverse = false } = {}) {
  if (!pathEl || typeof pathEl.getTotalLength !== 'function') return 0;
  const total = pathEl.getTotalLength() || 0;
  const p = clamp01(progress);
  pathEl.style.strokeDasharray = `${total}`;
  pathEl.style.strokeDashoffset = `${((reverse ? p - 1 : 1 - p) * total).toFixed(2)}`;
  return total;
}

/**
 * Returns { x, y } point along an SVG path at normalized progress [0..1] for glowing lead dots.
 */
export function svgPointAt(pathEl, progress) {
  if (!pathEl || typeof pathEl.getTotalLength !== 'function' || typeof pathEl.getPointAtLength !== 'function') {
    return { x: 0, y: 0 };
  }
  const total = pathEl.getTotalLength() || 0;
  const pt = pathEl.getPointAtLength(clamp01(progress) * total);
  return { x: pt.x, y: pt.y };
}

/**
 * Draws a deterministic animated cubic Bezier leader thread on Canvas 2D with optional arrow tip.
 */
export function drawThread(ctx, p0, p1, progress, {
  color = '#69d8ef',
  width = 2.2,
  dash = null,
  arrow = true,
  curve = 0.22,
  dotStart = true,
  glow = false,
} = {}) {
  if (!ctx || !p0 || !p1) return { x: p0?.x || 0, y: p0?.y || 0 };
  const p = easeOutExpo(clamp01(progress));
  if (p <= 0.001) return { x: p0.x, y: p0.y };

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const c1x = p0.x + dx * 0.45;
  const c1y = p0.y + dy * curve;
  const c2x = p0.x + dx * 0.55;
  const c2y = p1.y - dy * curve;

  const evalPt = (t) => {
    const mt = 1 - t;
    return {
      x: mt ** 3 * p0.x + 3 * mt ** 2 * t * c1x + 3 * mt * t ** 2 * c2x + t ** 3 * p1.x,
      y: mt ** 3 * p0.y + 3 * mt ** 2 * t * c1y + 3 * mt * t ** 2 * c2y + t ** 3 * p1.y,
    };
  };

  const steps = Math.max(12, Math.round(36 * p));
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (Array.isArray(dash) && dash.length) ctx.setLineDash(dash);
  if (glow) {
    ctx.shadowColor = color;
    ctx.shadowBlur = width * 4;
  }

  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  let last = p0;
  let prev = p0;
  for (let i = 1; i <= steps; i += 1) {
    prev = last;
    last = evalPt((i / steps) * p);
    ctx.lineTo(last.x, last.y);
  }
  ctx.stroke();

  if (dotStart) {
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p0.x, p0.y, Math.max(2.5, width * 1.5), 0, Math.PI * 2);
    ctx.fill();
  }

  if (arrow && p > 0.15) {
    const angle = Math.atan2(last.y - prev.y, last.x - prev.x);
    const headLen = Math.max(8, width * 4.2);
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(last.x - headLen * Math.cos(angle - 0.42), last.y - headLen * Math.sin(angle - 0.42));
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(last.x - headLen * Math.cos(angle + 0.42), last.y - headLen * Math.sin(angle + 0.42));
    ctx.stroke();
  }

  ctx.restore();
  return last;
}

/**
 * Mounts / updates a style-aware 4-corner micro-HUD and segmented TraceBar.
 * Respects bottom caption safe-zone (placed either at top edge or ultra-thin edge strip at y = 97%).
 */
export function mountHud(container, context = {}, state = {}, opts = {}) {
  if (!container || typeof document === 'undefined') return null;
  const hudCfg = {
    enabled: context?.style?.hud?.enabled ?? opts.enabled ?? true,
    cornerBrackets: context?.style?.hud?.cornerBrackets ?? opts.cornerBrackets ?? false,
    traceBar: context?.style?.hud?.traceBar ?? opts.traceBar ?? 'bottom-segmented',
    schematic: Boolean(opts.schematic),
    topLeft: opts.topLeft ?? (context.chapter?.title ? `${String((context.chapter.index ?? 0) + 1).padStart(2, '0')} · ${context.chapter.title}` : ''),
    topRight: opts.topRight ?? (context.style?.brandName || ''),
    bottomLeft: opts.bottomLeft ?? '',
    bottomRight: opts.bottomRight ?? '',
  };

  let root = container.querySelector(':scope > .cv-hud-layer');
  if (!hudCfg.enabled && !hudCfg.schematic) {
    if (root) root.style.display = 'none';
    return null;
  }

  const width = Number(context.width) || 1920;
  const height = Number(context.height) || 1080;
  const margin = Math.round(context?.safeZones?.hudMarginPx ?? Math.min(width, height) * 0.032);
  const captionBottom = Number(context?.safeZones?.captionBottomFraction ?? 0.18);
  const totalScenes = Math.max(1, Number(context.totalScenes) || 1);
  const sceneIndex = Math.max(0, Number(context.sceneIndex) || 0);
  const progress = clamp01(state?.progress ?? 0);

  if (!root) {
    root = document.createElement('div');
    root.className = 'cv-hud-layer';
    root.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:20;overflow:hidden;';
    container.append(root);
  }
  root.style.display = 'block';

  const ink = 'var(--cv-ink, #f6f8fc)';
  const muted = 'var(--cv-muted, #9aa7bb)';
  const accent = 'var(--cv-accent, #69d8ef)';
  const line = 'var(--cv-line, rgba(255,255,255,0.22))';
  const fontMono = 'var(--cv-font-mono, "JetBrains Mono", monospace)';
  const fontSize = Math.max(12, Math.round(Math.min(width, height) * 0.0135));

  const bracketSize = Math.round(Math.min(width, height) * 0.022);
  const bracketsHtml = hudCfg.cornerBrackets
    ? `
      <span style="position:absolute;left:${margin}px;top:${margin}px;width:${bracketSize}px;height:${bracketSize}px;border-left:2px solid ${line};border-top:2px solid ${line};"></span>
      <span style="position:absolute;right:${margin}px;top:${margin}px;width:${bracketSize}px;height:${bracketSize}px;border-right:2px solid ${line};border-top:2px solid ${line};"></span>
      <span style="position:absolute;left:${margin}px;bottom:${margin}px;width:${bracketSize}px;height:${bracketSize}px;border-left:2px solid ${line};border-bottom:2px solid ${line};"></span>
      <span style="position:absolute;right:${margin}px;bottom:${margin}px;width:${bracketSize}px;height:${bracketSize}px;border-right:2px solid ${line};border-bottom:2px solid ${line};"></span>
    `
    : '';

  const schematicBadge = hudCfg.schematic
    ? `<span style="display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:4px;border:1px solid ${line};background:color-mix(in srgb, var(--cv-surface, #141d2b) 82%, transparent);color:${muted};font-family:${fontMono};font-size:${Math.max(11, fontSize - 1)}px;letter-spacing:.12em;text-transform:uppercase;">SCHEMATIC</span>`
    : '';

  const topLeftText = hudCfg.topLeft ? escapeHtml(hudCfg.topLeft) : '';
  const topRightText = hudCfg.topRight ? escapeHtml(hudCfg.topRight) : '';

  const topRow = (topLeftText || topRightText || schematicBadge)
    ? `<div style="position:absolute;left:${margin + (hudCfg.cornerBrackets ? 14 : 0)}px;right:${margin + (hudCfg.cornerBrackets ? 14 : 0)}px;top:${margin + (hudCfg.cornerBrackets ? 6 : 0)}px;display:flex;justify-content:space-between;align-items:center;font-family:${fontMono};font-size:${fontSize}px;letter-spacing:.09em;text-transform:uppercase;color:${muted};">
        <span style="display:inline-flex;align-items:center;gap:10px;">${topLeftText ? `<span style="color:${ink};opacity:.82;">${topLeftText}</span>` : ''}${schematicBadge}</span>
        <span style="opacity:.78;">${topRightText}</span>
      </div>`
    : '';

  let traceHtml = '';
  if (hudCfg.traceBar && hudCfg.traceBar !== 'none') {
    const isTop = hudCfg.traceBar === 'top-segmented' || hudCfg.traceBar === 'top';
    const segCount = Math.min(16, totalScenes);
    const barPos = isTop
      ? `top:${Math.max(8, Math.round(margin * 0.45))}px;`
      : `bottom:${captionBottom > 0 ? Math.max(8, Math.round(height * 0.018)) : Math.max(14, Math.round(margin * 0.7))}px;`;
    const segs = Array.from({ length: segCount }, (_, i) => {
      const fillPct = i < sceneIndex ? 100 : i === sceneIndex ? Math.round(progress * 100) : 0;
      return `<span style="flex:1;height:3px;border-radius:999px;background:color-mix(in srgb, ${line} 70%, transparent);overflow:hidden;position:relative;"><span style="display:block;height:100%;width:${fillPct}%;background:${accent};"></span></span>`;
    }).join('');
    traceHtml = `<div style="position:absolute;left:${margin}px;right:${margin}px;${barPos}display:flex;gap:6px;align-items:center;">${segs}</div>`;
  }

  root.innerHTML = `${bracketsHtml}${topRow}${traceHtml}`;
  return root;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
