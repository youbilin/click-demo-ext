/* ClickVideo Scene Contract v1 & v2 Bootstrap Bridge */

function applyStyleContext(context) {
  const docEl = document.documentElement;
  if (context.theme) docEl.dataset.theme = context.theme;
  if (context.groundVariant) docEl.dataset.groundVariant = context.groundVariant;
  docEl.style.setProperty('--cv-width', `${context.width}px`);
  docEl.style.setProperty('--cv-height', `${context.height}px`);
  const vars = context.style?.cssVars;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      if (k.startsWith('--cv-') && typeof v === 'string') {
        docEl.style.setProperty(k, v);
      }
    }
  }
}

function parseRgb(str) {
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(String(str || ''));
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

function relativeLuminance({ r, g, b }) {
  const ch = [r, g, b].map((v) => {
    const s = Math.max(0, Math.min(1, v / 255));
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function contrastRatio(c1, c2) {
  if (!c1 || !c2) return null;
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function effectiveBackground(el) {
  let curr = el;
  while (curr && curr.nodeType === 1) {
    const bg = parseRgb(getComputedStyle(curr).backgroundColor);
    if (bg && bg.a > 0.25) return bg;
    curr = curr.parentElement;
  }
  return parseRgb(getComputedStyle(document.body).backgroundColor) || { r: 9, g: 13, b: 22, a: 1 };
}

function effectiveOpacity(el) {
  let op = 1;
  let curr = el;
  while (curr && curr.nodeType === 1) {
    const s = getComputedStyle(curr);
    if (s.display === 'none' || s.visibility === 'hidden') return 0;
    op *= Number(s.opacity ?? 1);
    if (op < 0.05) return op;
    curr = curr.parentElement;
  }
  return op;
}

function collectDomTelemetry(safeZoneOpts = {}) {
  const vw = window.innerWidth || Number(window.__CV_CONTEXT__?.width) || 1920;
  const vh = window.innerHeight || Number(window.__CV_CONTEXT__?.height) || 1080;
  const captionBottom = Number(safeZoneOpts.captionBottomFraction ?? window.__CV_CONTEXT__?.safeZones?.captionBottomFraction ?? 0);
  const captionTop = Number(safeZoneOpts.captionTopFraction ?? window.__CV_CONTEXT__?.safeZones?.captionTopFraction ?? 0);
  const captionBand = captionTop > 0
    ? { y0: vh * 0.03, y1: vh * Math.min(0.25, captionTop + 0.04) }
    : captionBottom > 0
      ? { y0: vh * (1 - Math.min(0.25, captionBottom + 0.01)), y1: vh * 0.96 }
      : null;

  const overflows = [];
  const captionCollisions = [];
  const smallText = [];
  const lowContrast = [];
  let visibleElementCount = 0;
  let totalVisibleChars = 0;
  let longestParagraphChars = 0;
  let topHeaderTextCount = 0;
  let cardLikeContainers = 0;
  const visibleTextSnippets = [];

  const candidates = document.querySelectorAll('body *');
  for (const el of candidates) {
    if (el.closest('.cv-hud-layer') || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    const style = getComputedStyle(el);
    if (effectiveOpacity(el) < 0.05) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;

    const directText = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent.trim())
      .join(' ')
      .trim();
    const isMediaOrCanvas = el.tagName === 'CANVAS' || el.tagName === 'SVG' || el.tagName === 'IMG' || el.tagName === 'VIDEO';
    if (directText || isMediaOrCanvas) visibleElementCount += 1;

    // 1. Viewport & clipping overflow check (only check leaf text or meaningful containers, ignore full-bleed decorative backdrops)
    const isBackdrop = el.dataset.cvBackdrop === 'true' || el.classList.contains('cv-backdrop') || el.classList.contains('bg-layer');
    const isCodeBlock = Boolean(el.closest('.code-window, .terminal, pre, code'));
    if (!isBackdrop && !isCodeBlock && directText) {
      const charCount = directText.replace(/\s+/g, '').length;
      totalVisibleChars += charCount;
      if (charCount > longestParagraphChars) longestParagraphChars = charCount;
      if (visibleTextSnippets.length < 30) visibleTextSnippets.push(directText.slice(0, 80));
      if (rect.top < vh * 0.22 && rect.height < vh * 0.16) topHeaderTextCount += 1;
    }
    if (!isBackdrop && !directText && rect.width > vw * 0.22 && rect.height > vh * 0.22 && rect.width < vw * 0.85) {
      const bg = parseRgb(style.backgroundColor);
      const borderW = parseFloat(style.borderTopWidth) || 0;
      if ((bg && bg.a > 0.2) && borderW >= 1) cardLikeContainers += 1;
    }
    if (!isBackdrop && directText) {
      if (rect.left < -2 || rect.top < -2 || rect.right > vw + 2 || rect.bottom > vh + 2) {
        overflows.push({
          text: directText.slice(0, 60),
          kind: 'viewport',
          rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
        });
      }
      if ((style.overflowX === 'hidden' || style.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 3) {
        overflows.push({
          text: directText.slice(0, 60),
          kind: 'clipped-x',
          rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        });
      }
      if ((style.overflowY === 'hidden' || style.overflow === 'hidden') && el.scrollHeight > el.clientHeight + 3) {
        overflows.push({
          text: directText.slice(0, 60),
          kind: 'clipped-y',
          rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
        });
      }

      // 2. Caption safe-zone collision check
      if (captionBand) {
        const overlapY = Math.max(0, Math.min(rect.bottom, captionBand.y1) - Math.max(rect.top, captionBand.y0));
        if (overlapY > 4 && rect.right > vw * 0.1 && rect.left < vw * 0.9) {
          captionCollisions.push({
            text: directText.slice(0, 60),
            overlapPx: Math.round(overlapY),
            rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
          });
        }
      }

      // 3. Mobile legibility font-size check (normalized to 1920 reference)
      const fontSizePx = parseFloat(style.fontSize) || 0;
      const normalized1080 = fontSizePx * (1920 / Math.max(320, vw));
      if (normalized1080 > 0 && normalized1080 < 16) {
        smallText.push({
          text: directText.slice(0, 60),
          fontSizePx: Math.round(fontSizePx * 10) / 10,
          normalized1080Px: Math.round(normalized1080 * 10) / 10,
        });
      }

      // 4. WCAG 2.1 contrast check for prominent text
      if (normalized1080 >= 24 && style.color !== 'rgba(0, 0, 0, 0)') {
        const fg = parseRgb(style.color);
        const bg = effectiveBackground(el);
        const ratio = contrastRatio(fg, bg);
        if (ratio !== null && ratio < 3.2) {
          lowContrast.push({
            text: directText.slice(0, 60),
            ratio: Math.round(ratio * 100) / 100,
          });
        }
      }
    }
  }

  return {
    viewport: { width: vw, height: vh },
    visibleElementCount,
    totalVisibleChars,
    longestParagraphChars,
    hasSlideHeaderStructure: topHeaderTextCount >= 2 && cardLikeContainers >= 2,
    visibleTextSnippets,
    overflows: overflows.slice(0, 20),
    captionCollisions: captionCollisions.slice(0, 20),
    smallText: smallText.slice(0, 15),
    lowContrast: lowContrast.slice(0, 15),
  };
}

function normalizeFocusAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const cx = Number.isFinite(Number(raw.cx)) ? clamp01(raw.cx) : clamp01((Number(raw.x) || 0.35) + (Number(raw.w) || 0.3) / 2);
  const cy = Number.isFinite(Number(raw.cy)) ? clamp01(raw.cy) : clamp01((Number(raw.y) || 0.35) + (Number(raw.h) || 0.3) / 2);
  const w = Math.max(0.04, Math.min(1, Number(raw.w) || 0.3));
  const h = Math.max(0.04, Math.min(1, Number(raw.h) || 0.3));
  const x = Number.isFinite(Number(raw.x)) ? clamp01(raw.x) : clamp01(cx - w / 2);
  const y = Number.isFinite(Number(raw.y)) ? clamp01(raw.y) : clamp01(cy - h / 2);
  return {
    x, y, w, h, cx, cy,
    radius: Number.isFinite(Number(raw.radius)) ? clamp01(raw.radius) : 0.04,
    kind: typeof raw.kind === 'string' ? raw.kind : 'focus',
  };
}

window.__CV_INIT__ = async (props, context) => {
  const scene = window.__CLICKVIDEO_SCENE__;
  if (!scene || typeof scene.init !== 'function' || typeof scene.seek !== 'function' || typeof scene.destroy !== 'function') {
    throw new Error('Scene must expose init, seek and destroy.');
  }
  applyStyleContext(context || {});
  window.__CV_CONTEXT__ = context;
  await scene.init(props || {}, context);
  await document.fonts.ready;
  window.__CV_CLOCK__.syncAnimations();
  window.__CV_READY__ = true;
};

let settledFonts = false;
window.__CV_SEEK__ = async (timeMs, frameState) => {
  if (!window.__CV_READY__) throw new Error('Scene is not initialized.');
  window.__CV_CLOCK__.seek(timeMs, frameState.frameIndex);
  const seekResult = await window.__CLICKVIDEO_SCENE__.seek(timeMs, frameState);
  void document.body.offsetHeight;
  window.__CV_CLOCK__.syncAnimations();
  await window.__CV_CLOCK__.flush();
  if (!settledFonts || document.fonts.status !== 'loaded') {
    for (let pass = 0; pass < 3; pass += 1) {
      await document.fonts.ready;
      await window.__CV_CLOCK__.flush();
      if (document.fonts.status === 'loaded') break;
    }
    // Re-run seek once after newly requested fonts & newly visible compositor layers settle
    // so the very first rendered frame is 100% byte-identical to subsequent reverse seeks.
    window.__CV_CLOCK__.seek(timeMs, frameState.frameIndex);
    await window.__CLICKVIDEO_SCENE__.seek(timeMs, frameState);
    void document.body.offsetHeight;
    window.__CV_CLOCK__.syncAnimations();
    await document.fonts.ready;
    await window.__CV_CLOCK__.flush();
    settledFonts = true;
  }
  window.__CV_CLOCK__.syncAnimations();
  const anchorRaw = typeof window.__CLICKVIDEO_SCENE__.getFocusAnchor === 'function'
    ? window.__CLICKVIDEO_SCENE__.getFocusAnchor(timeMs, frameState)
    : seekResult?.focusAnchor;
  return { focusAnchor: normalizeFocusAnchor(anchorRaw) };
};

window.__CV_TELEMETRY__ = (opts = {}) => collectDomTelemetry(opts);
window.__CV_DESTROY__ = () => { window.__CLICKVIDEO_SCENE__?.destroy(); window.__CV_READY__ = false; };

window.addEventListener('message', async (event) => {
  if (event.source !== window.parent || event.data?.type !== 'cv-scene-command') return;
  const { id, action, args = [] } = event.data;
  try {
    let data = null;
    if (action === 'init') await window.__CV_INIT__(...args);
    else if (action === 'seek') data = await window.__CV_SEEK__(...args);
    else if (action === 'telemetry') data = window.__CV_TELEMETRY__(...args);
    else if (action === 'destroy') window.__CV_DESTROY__();
    else throw new Error('Unknown scene command.');
    window.parent.postMessage({ type: 'cv-scene-result', id, ok: true, data }, '*');
  } catch (error) {
    window.parent.postMessage({ type: 'cv-scene-result', id, ok: false, error: error.message }, '*');
  }
});
