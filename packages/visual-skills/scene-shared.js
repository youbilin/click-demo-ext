/**
 * Shared v4 Scene Shell & Utilities for all 20 built-in Visual Skills.
 * Wires Style Skill procedural backdrop (`cv/style-backdrop`), Motion Kit post-fx,
 * HUD / TraceBar, subtitle safe-zone padding, and normalized focusAnchor measurement.
 */

import { applyPostFx, clamp01, createChoreographer, mountHud } from 'cv/kit';
import { drawBackdrop as styleDrawBackdrop } from 'cv/style-backdrop';

export const escape = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export const format = (value) => new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
  notation: Math.abs(Number(value) || 0) >= 100000 ? 'compact' : 'standard',
}).format(Number(value) || 0);

export const assetUrl = (path, context) => {
  if (!path) return '';
  if (/^(data:image\/|http:\/\/127\.0\.0\.1:)/.test(path)) return path;
  return new URL(path, context.assetsBaseUrl).href;
};

export const loadImage = (path, context) => new Promise((resolve, reject) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Scene image could not be loaded.'));
  img.src = assetUrl(path, context);
});

export const waitImg = async (img) => {
  if (!img) return;
  if (!img.complete) {
    await new Promise((resolve, reject) => {
      img.addEventListener('load', () => resolve(), { once: true });
      img.addEventListener('error', () => reject(new Error('Scene image could not be loaded.')), { once: true });
    });
  }
  if (!(img.naturalWidth > 0)) throw new Error('Scene image could not be loaded.');
  const probe = document.createElement('canvas');
  probe.width = 1;
  probe.height = 1;
  probe.getContext('2d').drawImage(img, 0, 0, 1, 1);
};

export const windowBar = (title) =>
  `<div class="window-bar"><i class="window-dot"></i><i class="window-dot"></i><i class="window-dot"></i><span class="meta">${escape(title)}</span></div>`;

export const enterEl = (el, amount, distance = 26) => {
  if (!el) return;
  const p = clamp01(amount);
  el.style.opacity = p.toFixed(4);
  el.style.transform = `translateY(${((1 - p) * distance).toFixed(2)}px)`;
};

/** Measures a DOM element's normalized [0..1] bounding box for focusAnchor continuous transitions. */
export function rectAnchor(el, context, kind = 'focus') {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const r = el.getBoundingClientRect();
  const vw = Math.max(1, Number(context?.width) || window.innerWidth || 1920);
  const vh = Math.max(1, Number(context?.height) || window.innerHeight || 1080);
  if (r.width < 4 || r.height < 4) return null;
  const x = clamp01(r.left / vw);
  const y = clamp01(r.top / vh);
  const w = clamp01(r.width / vw);
  const h = clamp01(r.height / vh);
  return { x, y, w, h, cx: clamp01(x + w / 2), cy: clamp01(y + h / 2), kind };
}

/**
 * Mounts a style-aware scene shell with procedural backdrop canvas, safe-zone padding,
 * choreographer, and HUD updater.
 */
export function mountSceneShell(root, className, context = {}, props = {}) {
  root.replaceChildren();
  const view = document.createElement('section');
  view.className = `scene ${className}`;
  if (props.variant) view.dataset.variant = String(props.variant);

  // Subtitle safe-zone auto-clearance so content stays cleanly above bottom captions
  const capBottom = Number(context?.safeZones?.captionBottomFraction || 0);
  const capTop = Number(context?.safeZones?.captionTopFraction || 0);
  if (capBottom > 0) {
    view.style.paddingBottom = `${Math.max(10, Math.round((capBottom + 0.03) * 100))}%`;
  }
  if (capTop > 0) {
    view.style.paddingTop = `${Math.max(9, Math.round((capTop + 0.03) * 100))}%`;
  }

  const bgCanvas = document.createElement('canvas');
  bgCanvas.className = 'cv-backdrop';
  bgCanvas.dataset.cvBackdrop = 'true';
  bgCanvas.width = Math.max(320, Math.round(context.width || 1920));
  bgCanvas.height = Math.max(180, Math.round(context.height || 1080));
  view.append(bgCanvas);

  const content = document.createElement('div');
  content.className = 'cv-scene-content';
  view.append(content);
  root.append(view);

  const ch = createChoreographer(context);
  const surface = context?.style?.surface || {};
  const mp = context?.style?.motionPersonality || {};

  function renderFrameChrome(timeMs, state = {}) {
    styleDrawBackdrop(bgCanvas, timeMs, context, state);
    const g = bgCanvas.getContext('2d');
    applyPostFx(g, timeMs, {
      grain: surface.grainOpacity ?? 0.024,
      vignette: surface.vignetteOpacity ?? 0.14,
      hardCutGlitchMs: mp.hardCutGlitchMs ?? 0,
      transitionActive: state.transitionRole && state.transitionRole !== 'none',
      frameIndex: state.frameIndex || 0,
      seed: 131 + (context.sceneIndex || 0) * 17,
    });
    mountHud(view, context, state, {
      schematic: Boolean(props.schematic),
      topRight: context?.style?.brandName || '',
    });
  }

  return { view, content, bgCanvas, ch, renderFrameChrome };
}
