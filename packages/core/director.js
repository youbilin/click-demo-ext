/**
 * Declarative Director & AI Post-Production Protocol for ClickVideo.
 *
 * Every high-craft visual setting (wallpaper backdrop, macOS window chrome,
 * spotlight dimming, anchored floating callouts, intro/outro promo title cards,
 * sound cues, zoom/speed segments) lives in a clean, human- and AI-readable
 * `session.director` object.
 *
 * Zero dependencies. Runs identically in Chrome Studio, Exported HTML, and
 * Node.js Agent CLI (`scripts/director.mjs`).
 */

import { clamp, isFrameAwaitingReview, normalizeCameraPolicy, round } from './model.js';
import { detectPiiMatches, redactText } from './pii-redactor.js';
import { redactMetadata } from './privacy-metadata.js';
import { normalizeTimeCuts } from './time-edits.js';

export const DIRECTOR_SCHEMA_VERSION = 1;

export const BACKDROP_PRESETS = {
  aurora: {
    id: 'aurora',
    css: 'radial-gradient(125% 110% at 14% 6%, #4f46e5 0%, #2563eb 38%, #0284c7 70%, #0f172a 100%)',
    stops: ['#4f46e5', '#2563eb', '#0284c7', '#0f172a'],
    light: false,
  },
  midnight: {
    id: 'midnight',
    css: 'radial-gradient(120% 110% at 18% 0%, #242936 0%, #141720 55%, #0c0d10 100%)',
    stops: ['#242936', '#141720', '#0c0d10'],
    light: false,
  },
  sunset: {
    id: 'sunset',
    css: 'linear-gradient(135deg, #f97316 0%, #db2777 50%, #4c1d95 100%)',
    stops: ['#f97316', '#db2777', '#4c1d95'],
    light: false,
  },
  ocean: {
    id: 'ocean',
    css: 'linear-gradient(135deg, #0ea5e9 0%, #1d4ed8 52%, #0f172a 100%)',
    stops: ['#0ea5e9', '#1d4ed8', '#0f172a'],
    light: false,
  },
  emerald: {
    id: 'emerald',
    css: 'linear-gradient(135deg, #10b981 0%, #0f766e 52%, #0f172a 100%)',
    stops: ['#10b981', '#0f766e', '#0f172a'],
    light: false,
  },
  pearl: {
    id: 'pearl',
    css: 'linear-gradient(135deg, #ffffff 0%, #eef2f6 52%, #dce2ec 100%)',
    stops: ['#ffffff', '#eef2f6', '#dce2ec'],
    light: true,
  },
  'style-auto': {
    id: 'style-auto',
    css: 'linear-gradient(135deg, #090d16 0%, #141d2b 55%, #090d16 100%)',
    stops: ['#090d16', '#141d2b', '#090d16'],
    light: false,
  },
  none: {
    id: 'none',
    css: 'transparent',
    stops: ['#111318', '#111318'],
    light: false,
  },
};

export const HIGHLIGHT_STYLES = ['halo', 'brackets', 'lift', 'outline', 'none'];
export const CALLOUT_STYLES = ['floating', 'bar', 'both', 'none'];
export const CALLOUT_PLACEMENTS = ['auto', 'top', 'bottom', 'left', 'right'];
export const CALLOUT_THEMES = ['dark-glass', 'light-frosted', 'accent'];
export const CAPTION_POSITIONS = ['bottom-center', 'top-center', 'bottom-left', 'bottom-right', 'top-left', 'top-right', 'custom'];
export const CAPTION_ANIMATIONS = ['fade-up', 'pop', 'none'];
export const RIPPLE_STYLES = ['double', 'pulse', 'none'];
export const SOUND_STYLES = ['crisp', 'soft', 'pop'];
export const ASPECT_RATIOS = ['auto', '16:9', '9:16', '1:1', '4:3', '3:4', '1.91:1'];
const SAFE_URL_RE = /^https?:\/\//i;
const SAFE_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export const CURSOR_PRESETS = {
  'macos-dark': {
    id: 'macos-dark',
    shape: 'classic',
    fillColor: '#0f172a',
    strokeColor: '#ffffff',
    clickColor: '#0284c7',
    glow: false,
  },
  'macos-light': {
    id: 'macos-light',
    shape: 'classic',
    fillColor: '#ffffff',
    strokeColor: '#0f172a',
    clickColor: '#0ea5e9',
    glow: false,
  },
  'neon-cyan': {
    id: 'neon-cyan',
    shape: 'classic',
    fillColor: '#06b6d4',
    strokeColor: '#ffffff',
    clickColor: '#a855f7',
    glow: true,
  },
  'minimal-dot': {
    id: 'minimal-dot',
    shape: 'dot',
    fillColor: '#0f172a',
    strokeColor: '#ffffff',
    clickColor: '#38bdf8',
    glow: true,
  },
  'ring-pointer': {
    id: 'ring-pointer',
    shape: 'ring',
    fillColor: '#0f172a',
    strokeColor: '#ffffff',
    clickColor: '#38bdf8',
    glow: true,
  },
};

export const MOTION_PRESETS = {
  'apple-keynote': {
    id: 'apple-keynote',
    easing: 'smooth',
    durationMs: 1150,
    holdMs: 1500,
    pullOutMs: 300,
    hoverRatio: 0.34,
  },
  'snappy-saas': {
    id: 'snappy-saas',
    easing: 'spring',
    durationMs: 760,
    holdMs: 1050,
    pullOutMs: 210,
    hoverRatio: 0.28,
  },
  cinematic: {
    id: 'cinematic',
    easing: 'glide',
    durationMs: 1450,
    holdMs: 1850,
    pullOutMs: 420,
    hoverRatio: 0.38,
  },
  'tutorial-calm': {
    id: 'tutorial-calm',
    easing: 'smooth',
    durationMs: 1350,
    holdMs: 2300,
    pullOutMs: 360,
    hoverRatio: 0.4,
  },
  'punchy-social': {
    id: 'punchy-social',
    easing: 'snap',
    durationMs: 600,
    holdMs: 900,
    pullOutMs: 160,
    hoverRatio: 0.24,
  },
};

export const DEFAULT_DIRECTOR = Object.freeze({
  version: DIRECTOR_SCHEMA_VERSION,
  aspectRatio: 'auto',
  backdrop: Object.freeze({
    preset: 'aurora',
    padding: 24,
    radius: 14,
    shadow: true,
    windowChrome: true,
    windowTitle: '',
  }),
  spotlight: Object.freeze({
    enabled: true,
    dimOpacity: 0.30,
  }),
  highlight: Object.freeze({
    style: 'halo',
    color: '#3b82f6',
    strokeWidth: 2,
    radius: 10,
    padding: 4,
    pulse: true,
  }),
  cursor: Object.freeze({
    preset: 'macos-dark',
    size: 1.0,
    fillColor: '',
    strokeColor: '',
    clickColor: '',
    ripple: 'double',
    springPhysics: true,
    motionBlur: true,
    hideIdle: false,
  }),
  pacing: Object.freeze({
    preset: 'apple-keynote',
    speed: 1.0,
    pullOutMs: null,
  }),
  caption: Object.freeze({
    position: 'bottom-center',
    customX: 50,
    customY: 88,
    fontSize: 13,
    fontWeight: 600,
    textColor: '#f1f5f9',
    bgColor: '#12141a',
    bgOpacity: 0.86,
    radius: 11,
    maxWidth: 680,
    animation: 'fade-up',
  }),
  callout: Object.freeze({
    style: 'floating',
    placement: 'auto',
    theme: 'dark-glass',
    fontSize: 13,
    maxWidth: 320,
    accentColor: '#3b82f6',
  }),
  intro: Object.freeze({
    enabled: false,
    badge: '',
    title: '',
    subtitle: '',
    durationMs: 1800,
  }),
  outro: Object.freeze({
    enabled: false,
    title: '',
    subtitle: '',
    ctaLabel: '',
    ctaUrl: '',
    durationMs: 2200,
  }),
  clickSound: Object.freeze({
    enabled: true,
    style: 'crisp',
  }),
  zoomSegments: Object.freeze([]),
  speedSegments: Object.freeze([]),
});

function cleanText(value, maxLen = 240) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function cleanUrl(value) {
  const s = cleanText(value, 400);
  return SAFE_URL_RE.test(s) ? s : '';
}

function cleanColor(value, fallback = '') {
  const s = cleanText(value, 16);
  return SAFE_COLOR_RE.test(s) ? s : fallback;
}

export function hexToRgba(hex, alpha = 1) {
  const clean = cleanColor(hex, '#020617').slice(1);
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${round(clamp(alpha, 0, 1), 3)})`;
}

export function resolveCursorStyle(director) {
  const dir = normalizeDirector(director);
  const preset = CURSOR_PRESETS[dir.cursor.preset] || CURSOR_PRESETS['macos-dark'];
  return {
    presetId: preset.id,
    shape: preset.shape,
    size: dir.cursor.size,
    fillColor: dir.cursor.fillColor || preset.fillColor,
    strokeColor: dir.cursor.strokeColor || preset.strokeColor,
    clickColor: dir.cursor.clickColor || preset.clickColor,
    glow: Boolean(preset.glow),
    ripple: dir.cursor.ripple,
    springPhysics: Boolean(dir.cursor.springPhysics),
    motionBlur: Boolean(dir.cursor.motionBlur),
    hideIdle: Boolean(dir.cursor.hideIdle),
  };
}

export function resolveMotionPacing(director) {
  const dir = normalizeDirector(director);
  const preset = MOTION_PRESETS[dir.pacing.preset] || MOTION_PRESETS['apple-keynote'];
  const speed = clamp(dir.pacing.speed ?? 1, 0.5, 2.0);
  return {
    presetId: preset.id,
    easing: preset.easing,
    speed,
    durationMs: Math.round(clamp(preset.durationMs / speed, 300, 3500)),
    holdMs: Math.round(clamp(preset.holdMs / speed, 450, 6000)),
    pullOutMs: Math.round(clamp((dir.pacing.pullOutMs ?? preset.pullOutMs) / speed, 100, 900)),
    hoverRatio: preset.hoverRatio,
  };
}

export function resolveAspectViewport(aspectRatio = 'auto', sourceViewport = null, maxSide = 1920) {
  const srcW = Math.max(2, Math.round(Number(sourceViewport?.width) || 1280));
  const srcH = Math.max(2, Math.round(Number(sourceViewport?.height) || 800));
  const map = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4, '1.91:1': 1.91 };
  const id = ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : 'auto';
  const ratio = id === 'auto' ? srcW / srcH : map[id];
  if (id === 'auto') {
    const w = srcW - (srcW % 2);
    const h = srcH - (srcH % 2);
    return { id, ratio, width: Math.max(2, w), height: Math.max(2, h) };
  }
  const base = Math.max(240, Math.round(maxSide));
  let width;
  let height;
  if (ratio >= 1) {
    width = base;
    height = Math.round(base / ratio);
  } else {
    height = base;
    width = Math.round(base * ratio);
  }
  return {
    id,
    ratio,
    width: Math.max(2, width - (width % 2)),
    height: Math.max(2, height - (height % 2)),
  };
}

export function resolveHighlightStyle(director) {
  const dir = normalizeDirector(director);
  const hl = dir.highlight || DEFAULT_DIRECTOR.highlight;
  return {
    style: HIGHLIGHT_STYLES.includes(hl.style) ? hl.style : DEFAULT_DIRECTOR.highlight.style,
    color: cleanColor(hl.color, DEFAULT_DIRECTOR.highlight.color),
    strokeWidth: round(clamp(hl.strokeWidth ?? DEFAULT_DIRECTOR.highlight.strokeWidth, 1, 5), 2),
    radius: Math.round(clamp(hl.radius ?? DEFAULT_DIRECTOR.highlight.radius, 0, 24)),
    padding: Math.round(clamp(hl.padding ?? DEFAULT_DIRECTOR.highlight.padding, 0, 16)),
    pulse: hl.pulse !== false,
  };
}

export const CAPTION_FONT_PRESETS = Object.freeze({
  'modern-sans': "'Inter', 'Noto Sans SC', sans-serif",
  'editorial-song': "'Noto Serif SC', 'STSong', 'SimSun', Georgia, serif",
  'editorial-kai': "'KaiTi', 'STKaiti', 'Kaiti SC', 'Noto Serif SC', serif",
});

export function normalizeStyleSkin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const stops = (Array.isArray(raw.backdropStops) ? raw.backdropStops : [])
    .map((c) => cleanColor(c, ''))
    .filter(Boolean)
    .slice(0, 4);
  if (!stops.length) return null;
  const backdropGrid = ['none', 'micro-cross', 'dots', 'grid', 'paper', 'scanlines'].includes(raw.backdropGrid)
    ? raw.backdropGrid
    : 'none';
  const windowChrome = ['macos', 'flat-minimal', 'editorial', 'terminal'].includes(raw.windowChrome)
    ? raw.windowChrome
    : 'macos';
  return {
    styleId: cleanText(raw.styleId || '', 64),
    light: Boolean(raw.light),
    backdropStops: stops.length >= 2 ? stops : [stops[0], stops[0]],
    backdropGrid,
    windowChrome,
    windowFrameColor: cleanColor(raw.windowFrameColor, raw.light ? '#f1f5f9' : '#0f172a'),
    windowBorderColor: cleanColor(raw.windowBorderColor, raw.light ? '#d6d9e0' : '#263246'),
    highlightColor: cleanColor(raw.highlightColor, '#38bdf8'),
    highlightStyle: HIGHLIGHT_STYLES.includes(raw.highlightStyle) ? raw.highlightStyle : 'halo',
    calloutTheme: CALLOUT_THEMES.includes(raw.calloutTheme) ? raw.calloutTheme : (raw.light ? 'light-frosted' : 'dark-glass'),
    cursorPreset: CURSOR_PRESETS[raw.cursorPreset] ? raw.cursorPreset : (raw.light ? 'macos-dark' : 'macos-light'),
    captionAccent: cleanColor(raw.captionAccent, cleanColor(raw.highlightColor, '#38bdf8')),
  };
}

export function normalizeDirector(raw = null, { stageStyle = 'framed' } = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const b = src.backdrop && typeof src.backdrop === 'object' ? src.backdrop : {};
  const sp = src.spotlight && typeof src.spotlight === 'object' ? src.spotlight : {};
  const hl = src.highlight && typeof src.highlight === 'object' ? src.highlight : {};
  const cur = src.cursor && typeof src.cursor === 'object' ? src.cursor : {};
  const pac = src.pacing && typeof src.pacing === 'object' ? src.pacing : {};
  const cap = src.caption && typeof src.caption === 'object' ? src.caption : {};
  const co = src.callout && typeof src.callout === 'object' ? src.callout : {};
  const intro = src.intro && typeof src.intro === 'object' ? src.intro : {};
  const outro = src.outro && typeof src.outro === 'object' ? src.outro : {};
  const sound = src.clickSound && typeof src.clickSound === 'object' ? src.clickSound : {};

  let preset = typeof b.preset === 'string' && BACKDROP_PRESETS[b.preset] ? b.preset : DEFAULT_DIRECTOR.backdrop.preset;
  if (stageStyle === 'bleed' && !b.preset) preset = 'none';

  const cursorPreset = typeof cur.preset === 'string' && CURSOR_PRESETS[cur.preset] ? cur.preset : DEFAULT_DIRECTOR.cursor.preset;
  const pacingPreset = typeof pac.preset === 'string' && MOTION_PRESETS[pac.preset] ? pac.preset : DEFAULT_DIRECTOR.pacing.preset;
  const weightRaw = Number(cap.fontWeight);
  const fontWeight = [400, 500, 600, 700].includes(weightRaw) ? weightRaw : DEFAULT_DIRECTOR.caption.fontWeight;

  const zoomSegments = Array.isArray(src.zoomSegments)
    ? src.zoomSegments
        .filter((z) => z && Number.isFinite(Number(z.startMs)) && Number.isFinite(Number(z.endMs)) && Number(z.endMs) > Number(z.startMs))
        .slice(0, 60)
        .map((z) => ({
          startMs: Math.max(0, Math.round(Number(z.startMs))),
          endMs: Math.max(100, Math.round(Number(z.endMs))),
          nx: round(clamp(z.nx ?? 0.5, 0, 1)),
          ny: round(clamp(z.ny ?? 0.5, 0, 1)),
          scale: round(clamp(z.scale ?? 1.65, 1, 2.6), 2),
        }))
    : [];

  const speedSegments = Array.isArray(src.speedSegments)
    ? src.speedSegments
        .filter((s) => s && Number.isFinite(Number(s.startMs)) && Number.isFinite(Number(s.endMs)) && Number(s.endMs) > Number(s.startMs))
        .slice(0, 60)
        .map((s) => ({
          startMs: Math.max(0, Math.round(Number(s.startMs))),
          endMs: Math.max(100, Math.round(Number(s.endMs))),
          rate: round(clamp(s.rate ?? 1.5, 0.5, 4), 2),
        }))
    : [];

  return {
    version: DIRECTOR_SCHEMA_VERSION,
    cameraPolicy: normalizeCameraPolicy(src.cameraPolicy),
    captionStyle: {
      template: ['kinetic-pop', 'apple-glass', 'dual-lang', 'minimal-outline', 'sidebar-script', 'editorial-serif', 'editorial-kai'].includes(src.captionStyle?.template) ? src.captionStyle.template : 'apple-glass',
      autoAvoidTarget: src.captionStyle?.autoAvoidTarget !== false,
      fontSize: Math.round(clamp(src.captionStyle?.fontSize ?? 42, 16, 120)),
      accentColor: cleanColor(src.captionStyle?.accentColor, '#38bdf8'),
      position: CAPTION_POSITIONS.includes(src.captionStyle?.position) ? src.captionStyle.position : 'bottom-center',
      fontFamily: /^[\w\s,"'\-\u4e00-\u9fff]{1,200}$/.test(src.captionStyle?.fontFamily || '') ? src.captionStyle.fontFamily : (
        src.captionStyle?.template === 'editorial-kai' ? CAPTION_FONT_PRESETS['editorial-kai']
          : src.captionStyle?.template === 'editorial-serif' ? CAPTION_FONT_PRESETS['editorial-song']
          : CAPTION_FONT_PRESETS['modern-sans']
      ),
    },
    sfx: {
      enabled: src.sfx?.enabled !== false,
      volume: clamp(src.sfx?.volume ?? 0.45, 0, 1),
      clickStyle: cleanText(src.sfx?.clickStyle || 'crisp', 48),
      typingStyle: cleanText(src.sfx?.typingStyle || 'mechanical-soft', 48),
      transitionStyle: cleanText(src.sfx?.transitionStyle || 'subtle-whoosh', 48),
    },
    aspectRatio: ASPECT_RATIOS.includes(src.aspectRatio) ? src.aspectRatio : DEFAULT_DIRECTOR.aspectRatio,
    backdrop: {
      preset,
      padding: Math.round(clamp(b.padding ?? DEFAULT_DIRECTOR.backdrop.padding, 0, 64)),
      radius: Math.round(clamp(b.radius ?? DEFAULT_DIRECTOR.backdrop.radius, 0, 28)),
      shadow: b.shadow !== false,
      windowChrome: b.windowChrome !== undefined ? Boolean(b.windowChrome) : DEFAULT_DIRECTOR.backdrop.windowChrome,
      windowTitle: cleanText(b.windowTitle, 120),
    },
    spotlight: {
      enabled: sp.enabled !== undefined ? Boolean(sp.enabled) : DEFAULT_DIRECTOR.spotlight.enabled,
      dimOpacity: round(clamp(sp.dimOpacity ?? DEFAULT_DIRECTOR.spotlight.dimOpacity, 0, 0.8), 2),
    },
    highlight: {
      style: HIGHLIGHT_STYLES.includes(hl.style) ? hl.style : DEFAULT_DIRECTOR.highlight.style,
      color: cleanColor(hl.color, DEFAULT_DIRECTOR.highlight.color),
      strokeWidth: round(clamp(hl.strokeWidth ?? DEFAULT_DIRECTOR.highlight.strokeWidth, 1, 5), 2),
      radius: Math.round(clamp(hl.radius ?? DEFAULT_DIRECTOR.highlight.radius, 0, 24)),
      padding: Math.round(clamp(hl.padding ?? DEFAULT_DIRECTOR.highlight.padding, 0, 16)),
      pulse: hl.pulse !== undefined ? Boolean(hl.pulse) : DEFAULT_DIRECTOR.highlight.pulse,
    },
    cursor: {
      preset: cursorPreset,
      size: round(clamp(cur.size ?? DEFAULT_DIRECTOR.cursor.size, 0.75, 1.8), 2),
      fillColor: cleanColor(cur.fillColor, ''),
      strokeColor: cleanColor(cur.strokeColor, ''),
      clickColor: cleanColor(cur.clickColor, ''),
      ripple: RIPPLE_STYLES.includes(cur.ripple) ? cur.ripple : DEFAULT_DIRECTOR.cursor.ripple,
      springPhysics: cur.springPhysics !== undefined ? Boolean(cur.springPhysics) : DEFAULT_DIRECTOR.cursor.springPhysics,
      motionBlur: cur.motionBlur !== undefined ? Boolean(cur.motionBlur) : DEFAULT_DIRECTOR.cursor.motionBlur,
      hideIdle: cur.hideIdle !== undefined ? Boolean(cur.hideIdle) : DEFAULT_DIRECTOR.cursor.hideIdle,
    },
    pacing: {
      preset: pacingPreset,
      speed: round(clamp(pac.speed ?? DEFAULT_DIRECTOR.pacing.speed, 0.5, 2.0), 2),
      pullOutMs: Number.isFinite(Number(pac.pullOutMs)) && Number(pac.pullOutMs) > 0 ? Math.round(clamp(pac.pullOutMs, 100, 900)) : null,
    },
    caption: {
      position: CAPTION_POSITIONS.includes(cap.position) ? cap.position : DEFAULT_DIRECTOR.caption.position,
      customX: Math.round(clamp(cap.customX ?? DEFAULT_DIRECTOR.caption.customX, 5, 95)),
      customY: Math.round(clamp(cap.customY ?? DEFAULT_DIRECTOR.caption.customY, 5, 95)),
      fontSize: Math.round(clamp(cap.fontSize ?? DEFAULT_DIRECTOR.caption.fontSize, 12, 28)),
      fontWeight,
      textColor: cleanColor(cap.textColor, DEFAULT_DIRECTOR.caption.textColor),
      bgColor: cleanColor(cap.bgColor, DEFAULT_DIRECTOR.caption.bgColor),
      bgOpacity: round(clamp(cap.bgOpacity ?? DEFAULT_DIRECTOR.caption.bgOpacity, 0, 1), 2),
      radius: Math.round(clamp(cap.radius ?? DEFAULT_DIRECTOR.caption.radius, 0, 24)),
      maxWidth: Math.round(clamp(cap.maxWidth ?? DEFAULT_DIRECTOR.caption.maxWidth, 240, 960)),
      animation: CAPTION_ANIMATIONS.includes(cap.animation) ? cap.animation : DEFAULT_DIRECTOR.caption.animation,
    },
    callout: {
      style: CALLOUT_STYLES.includes(co.style) ? co.style : DEFAULT_DIRECTOR.callout.style,
      placement: CALLOUT_PLACEMENTS.includes(co.placement) ? co.placement : DEFAULT_DIRECTOR.callout.placement,
      theme: CALLOUT_THEMES.includes(co.theme) ? co.theme : DEFAULT_DIRECTOR.callout.theme,
      fontSize: Math.round(clamp(co.fontSize ?? DEFAULT_DIRECTOR.callout.fontSize, 11, 18)),
      maxWidth: Math.round(clamp(co.maxWidth ?? DEFAULT_DIRECTOR.callout.maxWidth, 200, 480)),
      accentColor: cleanColor(co.accentColor, DEFAULT_DIRECTOR.callout.accentColor),
    },
    intro: {
      enabled: Boolean(intro.enabled) && Boolean(cleanText(intro.title, 120)),
      badge: cleanText(intro.badge, 48),
      title: cleanText(intro.title, 120),
      subtitle: cleanText(intro.subtitle, 240),
      durationMs: Math.round(clamp(intro.durationMs ?? DEFAULT_DIRECTOR.intro.durationMs, 800, 6000)),
    },
    outro: {
      enabled: Boolean(outro.enabled) && Boolean(cleanText(outro.title, 120)),
      title: cleanText(outro.title, 120),
      subtitle: cleanText(outro.subtitle, 240),
      ctaLabel: cleanText(outro.ctaLabel, 60),
      ctaUrl: cleanUrl(outro.ctaUrl),
      durationMs: Math.round(clamp(outro.durationMs ?? DEFAULT_DIRECTOR.outro.durationMs, 800, 6000)),
    },
    clickSound: {
      enabled: sound.enabled !== undefined ? Boolean(sound.enabled) : DEFAULT_DIRECTOR.clickSound.enabled,
      style: SOUND_STYLES.includes(sound.style) ? sound.style : DEFAULT_DIRECTOR.clickSound.style,
    },
    zoomSegments,
    speedSegments,
    timelineCuts: normalizeTimeCuts(src.timelineCuts),
    ...(normalizeStyleSkin(src.styleSkin) ? { styleSkin: normalizeStyleSkin(src.styleSkin) } : {}),
  };
}

export function resolveBackdrop(director, stageStyle = 'framed') {
  const dir = normalizeDirector(director, { stageStyle });
  const presetKey = stageStyle === 'bleed' ? 'none' : dir.backdrop.preset;
  let preset = BACKDROP_PRESETS[presetKey] || BACKDROP_PRESETS.midnight;
  if (presetKey === 'style-auto' && dir.styleSkin) {
    const skin = dir.styleSkin;
    const stops = skin.backdropStops;
    preset = {
      id: 'style-auto',
      stops,
      light: skin.light,
      grid: skin.backdropGrid,
      windowChromeStyle: skin.windowChrome,
      windowFrameColor: skin.windowFrameColor,
      windowBorderColor: skin.windowBorderColor,
      css: `linear-gradient(135deg, ${stops.map((c, idx) => `${c} ${Math.round((idx / Math.max(1, stops.length - 1)) * 100)}%`).join(', ')})`,
    };
  }
  return {
    ...dir.backdrop,
    presetKey,
    preset,
    framed: presetKey !== 'none',
  };
}

/**
 * Strips heavy frame data and redaction boxes into a compact, token-efficient
 * semantic script that any LLM or Coding Agent can inspect and edit cleanly.
 */
export function extractCompactScript(session) {
  session = redactMetadata(session);
  const director = normalizeDirector(session?.director, { stageStyle: session?.stageStyle });
  return {
    title: redactText(session?.title || 'Untitled Demo'),
    description: redactText(session?.description || ''),
    siteUrl: session?.siteUrl || '',
    motion: session?.motion || 'smooth',
    director: {
      aspectRatio: director.aspectRatio,
      backdrop: director.backdrop,
      spotlight: director.spotlight,
      highlight: director.highlight,
      cursor: director.cursor,
      pacing: director.pacing,
      caption: director.caption,
      callout: director.callout,
      intro: director.intro,
      outro: director.outro,
      clickSound: director.clickSound,
    },
    steps: (session?.steps || []).map((step, i) => {
      const compactStep = {
        index: i + 1,
        id: step.id,
        kind: step.kind || 'click',
        label: redactText(step.label || ''),
        note: redactText(step.note || ''),
        calloutTitle: redactText(step.calloutTitle || ''),
        calloutBody: redactText(step.calloutBody || ''),
        pageUrl: step.pageUrl || '',
        zoomEnabled: step.zoomEnabled !== false && step.kind !== 'result',
        scale: step.scale ?? 1.55,
        durationMs: step.durationMs ?? 1100,
        holdMs: step.holdMs ?? 1400,
        spotlight: step.spotlight !== false,
        highlightEnabled: step.highlightEnabled !== false,
        hasTargetRect: Boolean(step.nRect),
      };
      if (step.desktop) {
        compactStep.desktop = {
          ...step.desktop,
          windowTitle: redactText(step.desktop.windowTitle || ''),
          controlName: redactText(step.desktop.controlName || ''),
        };
      }
      if (step.keystroke) compactStep.keystroke = step.keystroke;
      return compactStep;
    }),
  };
}

/**
 * Builds a ready-to-paste prompt + compact JSON for any external AI (ChatGPT,
 * Claude, Gemini, Antigravity, Cursor) to write promo copy, subtitles, floating
 * callout cards, intro/outro cards, and pacing without manual GUI editing.
 */
export function buildAiDirectorPrompt(session, { lang = 'zh', goal = '' } = {}) {
  const script = extractCompactScript(session);
  const presetList = Object.keys(BACKDROP_PRESETS).join(' | ');
  const isZh = lang === 'zh';

  if (isZh) {
    const goalLine = goal ? `宣传目标 / 受众：${goal.trim()}\n` : '';
    return [
      '你是顶级 SaaS 产品演示导演（参考 Screen Studio / Linear / Arcade 风格）。',
      '请根据下面录制好的操作时间轴，为这个产品演示撰写有说服力的宣传标题、片头片尾卡、精炼步骤字幕和贴近按钮的悬浮气泡讲解，并优化镜头节奏。',
      goalLine,
      '要求：',
      '1. 只输出一个合法的 JSON 对象（可用 ```json 包裹），不要删减或改写步骤 `id`。',
      '2. 字幕 `label` 要短促有力（8~18字），悬浮气泡 `calloutTitle` 突出价值点，`calloutBody` 一句话说清好处（15~36字）。',
      '3. `director.backdrop.preset` 可选：' + presetList + '；`director.aspectRatio` 可选：auto | 16:9 | 9:16 | 1:1 | 4:3；`director.highlight.style` 可选：halo | brackets | lift | outline | none；`director.callout.style` 可选：floating | bar | both | none。',
      '4. 可开启 `director.intro`（片头标题卡）与 `director.outro`（片尾行动号召卡），按重点微调每步 `scale`（1.0~2.2）与 `holdMs`（1000~2800）。',
      '',
      '返回 JSON 结构示例：',
      '```json',
      JSON.stringify(
        {
          title: '产品演示主标题',
          motion: 'smooth',
          director: {
            backdrop: { preset: 'aurora', windowChrome: true, windowTitle: 'app.example.com' },
            spotlight: { enabled: true, dimOpacity: 0.42 },
            callout: { style: 'floating' },
            intro: { enabled: true, badge: 'PRODUCT TOUR', title: '30 秒上手核心工作流', subtitle: '零配置，开箱即用', durationMs: 1800 },
            outro: { enabled: true, title: '立即体验', subtitle: '开源、100% 本地运行', ctaLabel: '重新播放' },
            clickSound: { enabled: true, style: 'crisp' },
          },
          steps: [
            { index: 1, id: script.steps[0]?.id || 'step_1', label: '步骤字幕', calloutTitle: '悬浮气泡标题', calloutBody: '一句话说明这个功能为什么好用', scale: 1.65, holdMs: 1600 },
          ],
        },
        null,
        2,
      ),
      '```',
      '',
      '当前录制时间轴（输入）：',
      '```json',
      JSON.stringify(script, null, 2),
      '```',
    ].join('\n');
  }

  const goalLine = goal ? `Goal / audience: ${goal.trim()}\n` : '';
  return [
    'You are a top-tier SaaS product demo director (Screen Studio / Linear / Arcade craft).',
    'Rewrite the recorded interaction timeline below into a punchy, high-converting product walkthrough with intro/outro cards, crisp step captions, anchored floating callouts, and tuned zoom pacing.',
    goalLine,
    'Rules:',
    '1. Return ONLY one valid JSON object (optionally wrapped in ```json fences). Keep step `id` values intact.',
    '2. Keep `label` concise (4–8 words), `calloutTitle` benefit-driven, and `calloutBody` a single crisp sentence.',
    `3. Valid \`director.backdrop.preset\` values: ${presetList}. Valid \`director.aspectRatio\` values: auto | 16:9 | 9:16 | 1:1 | 4:3. Valid \`director.highlight.style\` values: halo | brackets | lift | outline | none. Valid \`director.callout.style\` values: floating | bar | both | none.`,
    '4. Enable `director.intro` and `director.outro` cards as appropriate, and tune `scale` (1.0–2.2) and `holdMs` (1000–2800).',
    '',
    'Recorded timeline (input):',
    '```json',
    JSON.stringify(script, null, 2),
    '```',
  ].join('\n');
}

/**
 * Extracts a JSON object from either plain JSON text or an LLM response that
 * wraps the payload in ```json ... ``` markdown fences.
 */
export function extractJsonObject(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  const text = String(input || '').trim();
  if (!text) throw new Error('empty_input');

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenceMatch ? fenceMatch[1].trim() : text;

  try {
    const parsed = JSON.parse(candidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not_object');
    return parsed;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const sliced = JSON.parse(candidate.slice(start, end + 1));
      if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced;
    }
    throw new Error('invalid_json');
  }
}

/**
 * Validates and applies an AI Director JSON patch to a session without
 * mutating the input session object or dropping captured frames/regions.
 */
export function applyDirectorPatch(session, patchOrText) {
  if (!session || typeof session !== 'object') {
    return { ok: false, error: 'missing_session', warnings: [] };
  }

  let patch;
  try {
    patch = extractJsonObject(patchOrText);
  } catch (err) {
    return { ok: false, error: err?.message || 'invalid_json', warnings: [] };
  }

  const warnings = [];
  const next = JSON.parse(JSON.stringify(session));
  const currentDirector = normalizeDirector(next.director, { stageStyle: next.stageStyle });

  if (typeof patch.title === 'string' && patch.title.trim()) {
    next.title = patch.title.trim().slice(0, 120);
  }
  if (typeof patch.description === 'string') {
    next.description = patch.description.trim().slice(0, 500);
  }
  if (typeof patch.motion === 'string' && ['smooth', 'spring', 'glide', 'snap', 'linear'].includes(patch.motion)) {
    next.motion = patch.motion;
  }

  if (patch.director && typeof patch.director === 'object') {
    const d = patch.director;
    const merged = {
      cameraPolicy: { ...currentDirector.cameraPolicy, ...(d.cameraPolicy || {}) },
      captionStyle: { ...currentDirector.captionStyle, ...(d.captionStyle || {}) },
      sfx: { ...currentDirector.sfx, ...(d.sfx || {}) },
      aspectRatio: ASPECT_RATIOS.includes(d.aspectRatio) ? d.aspectRatio : currentDirector.aspectRatio,
      backdrop: { ...currentDirector.backdrop, ...(d.backdrop || {}) },
      spotlight: { ...currentDirector.spotlight, ...(d.spotlight || {}) },
      highlight: { ...currentDirector.highlight, ...(d.highlight || {}) },
      cursor: { ...currentDirector.cursor, ...(d.cursor || {}) },
      pacing: { ...currentDirector.pacing, ...(d.pacing || {}) },
      caption: { ...currentDirector.caption, ...(d.caption || {}) },
      callout: { ...currentDirector.callout, ...(d.callout || {}) },
      intro: { ...currentDirector.intro, ...(d.intro || {}) },
      outro: { ...currentDirector.outro, ...(d.outro || {}) },
      clickSound: { ...currentDirector.clickSound, ...(d.clickSound || {}) },
      zoomSegments: Array.isArray(d.zoomSegments) ? d.zoomSegments : currentDirector.zoomSegments,
      speedSegments: Array.isArray(d.speedSegments) ? d.speedSegments : currentDirector.speedSegments,
    };
    if (d.backdrop?.preset && !BACKDROP_PRESETS[d.backdrop.preset]) {
      warnings.push(`Unknown backdrop preset "${d.backdrop.preset}" ignored.`);
      merged.backdrop.preset = currentDirector.backdrop.preset;
    }
    if (d.cursor?.preset && !CURSOR_PRESETS[d.cursor.preset]) {
      warnings.push(`Unknown cursor preset "${d.cursor.preset}" ignored.`);
      merged.cursor.preset = currentDirector.cursor.preset;
    }
    if (d.pacing?.preset && !MOTION_PRESETS[d.pacing.preset]) {
      warnings.push(`Unknown motion preset "${d.pacing.preset}" ignored.`);
      merged.pacing.preset = currentDirector.pacing.preset;
    }
    next.director = normalizeDirector(merged, { stageStyle: next.stageStyle });
    next.stageStyle = next.director.backdrop.preset === 'none' ? 'bleed' : 'framed';
    if (d.pacing?.preset && MOTION_PRESETS[d.pacing.preset] && !patch.motion) {
      next.motion = MOTION_PRESETS[d.pacing.preset].easing;
    }
  } else {
    next.director = currentDirector;
  }

  let stepsUpdated = 0;
  if (Array.isArray(patch.steps) && Array.isArray(next.steps)) {
    for (const item of patch.steps) {
      if (!item || typeof item !== 'object') continue;
      let idx = -1;
      if (item.id) idx = next.steps.findIndex((s) => s.id === item.id);
      if (idx === -1 && Number.isInteger(item.index)) {
        // Support 1-based index (as emitted by extractCompactScript) or 0-based when 0 is passed.
        const candidate = item.index >= 1 ? item.index - 1 : item.index;
        if (candidate >= 0 && candidate < next.steps.length) idx = candidate;
      }
      if (idx === -1) {
        warnings.push(`Step reference ${item.id || item.index} did not match any step.`);
        continue;
      }
      const target = next.steps[idx];
      if (typeof item.label === 'string') target.label = item.label.trim().slice(0, 240);
      if (typeof item.note === 'string') target.note = item.note.trim().slice(0, 600);
      if (typeof item.calloutTitle === 'string') target.calloutTitle = item.calloutTitle.trim().slice(0, 120);
      if (typeof item.calloutBody === 'string') target.calloutBody = item.calloutBody.trim().slice(0, 360);
      if (typeof item.spotlight === 'boolean') target.spotlight = item.spotlight;
      if (typeof item.highlightEnabled === 'boolean') target.highlightEnabled = item.highlightEnabled;
      if (typeof item.zoomEnabled === 'boolean' && target.kind !== 'result') {
        target.zoomEnabled = item.zoomEnabled;
        if (!item.zoomEnabled) target.scale = 1;
      }
      if (Number.isFinite(Number(item.scale)) && target.kind !== 'result') {
        target.scale = round(clamp(item.scale, 1, 2.6), 2);
        if (item.zoomEnabled === undefined) target.zoomEnabled = target.scale > 1.04;
      }
      if (Number.isFinite(Number(item.durationMs))) {
        target.durationMs = Math.round(clamp(item.durationMs, 200, 6000));
      }
      if (Number.isFinite(Number(item.holdMs))) {
        target.holdMs = Math.round(clamp(item.holdMs, 400, 12000));
      }
      stepsUpdated += 1;
    }
  }

  next.updatedAt = Date.now();
  return {
    ok: true,
    session: next,
    summary: {
      titleUpdated: Boolean(patch.title),
      directorUpdated: Boolean(patch.director),
      stepsUpdated,
      introEnabled: next.director.intro.enabled,
      outroEnabled: next.director.outro.enabled,
      backdrop: next.director.backdrop.preset,
    },
    warnings,
  };
}

/**
 * Inspects a recorded session for unreviewed OCR frames, leaked PII text,
 * form-input streaks, pacing outliers, oversized zooms, and missing metadata,
 * returning structured findings plus a one-shot `suggestedPatch` compatible
 * with `applyDirectorPatch()`.
 */
export function diagnoseDemoSession(session) {
  const steps = Array.isArray(session?.steps) ? session.steps : [];
  if (!session || !steps.length) {
    return {
      score: 0,
      summary: { stepCount: 0, errorCount: 1, warningCount: 0, infoCount: 0 },
      issues: [{ code: 'empty_session', severity: 'error', message: 'Session contains no steps.' }],
      suggestedPatch: {},
    };
  }

  const director = normalizeDirector(session.director, { stageStyle: session.stageStyle });
  const issues = [];
  const stepPatchMap = new Map();
  const rootPatch = {};
  const directorPatch = {};

  const mergeStepPatch = (step, fields) => {
    const existing = stepPatchMap.get(step.id) || { id: step.id };
    Object.assign(existing, fields);
    stepPatchMap.set(step.id, existing);
  };

  for (const field of ['title', 'description']) {
    const raw = typeof session[field] === 'string' ? session[field] : '';
    const matches = detectPiiMatches(raw);
    if (matches.length) {
      issues.push({
        code: 'pii_in_text',
        severity: 'error',
        field,
        piiTypes: [...new Set(matches.map((m) => m.type))],
        message: `Detected unmasked PII in session ${field}.`,
      });
      rootPatch[field] = redactText(raw);
    }
  }

  let currentInputStreak = 0;
  let maxInputStreak = 0;
  let inputCount = 0;

  steps.forEach((step, idx) => {
    const stepIndex = idx + 1;
    const kind = step.kind || 'click';
    if (kind === 'input') {
      inputCount += 1;
      currentInputStreak += 1;
      maxInputStreak = Math.max(maxInputStreak, currentInputStreak);
    } else {
      currentInputStreak = 0;
    }

    if (isFrameAwaitingReview(step)) {
      issues.push({
        code: 'ocr_review',
        severity: 'error',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} is awaiting desktop OCR PII review.`,
      });
    }

    for (const field of ['label', 'note', 'calloutTitle', 'calloutBody']) {
      const raw = typeof step[field] === 'string' ? step[field] : '';
      const matches = detectPiiMatches(raw);
      if (matches.length) {
        issues.push({
          code: 'pii_in_text',
          severity: 'error',
          stepIndex,
          stepId: step.id,
          field,
          piiTypes: [...new Set(matches.map((m) => m.type))],
          message: `Step ${stepIndex} "${field}" contains unmasked PII (${matches.map((m) => m.type).join(', ')}).`,
        });
        mergeStepPatch(step, { [field]: redactText(raw) });
      }
    }

    const holdMs = Number(step.holdMs ?? 1400);
    if (holdMs < 600) {
      issues.push({
        code: 'pacing_outlier',
        severity: 'warning',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} holdMs (${holdMs}ms) is too brief to read; recommend 1100ms.`,
      });
      mergeStepPatch(step, { holdMs: 1100 });
    } else if (holdMs > 5000 && !step.audio?.dataUrl) {
      issues.push({
        code: 'pacing_outlier',
        severity: 'warning',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} holdMs (${holdMs}ms) lingers without voiceover; recommend 2400ms.`,
      });
      mergeStepPatch(step, { holdMs: 2400 });
    }

    if (kind !== 'result' && step.zoomEnabled !== false && Number(step.scale) > 2.2) {
      issues.push({
        code: 'oversized_zoom',
        severity: 'warning',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} zoom scale (${step.scale}x) is aggressive; recommend 1.85x.`,
      });
      mergeStepPatch(step, { scale: 1.85 });
    }

    if (['click', 'right-click', 'double-click', 'input'].includes(kind) && !step.nRect) {
      issues.push({
        code: 'missing_target_rect',
        severity: 'info',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} has no target bounding box (nRect); add via Studio Target Editor if needed.`,
      });
    }

    if (!String(step.label || '').trim()) {
      issues.push({
        code: 'missing_caption',
        severity: 'warning',
        stepIndex,
        stepId: step.id,
        message: `Step ${stepIndex} is missing a step caption label.`,
      });
    }
  });

  const formHeavy = maxInputStreak >= 2 || (steps.length >= 3 && inputCount / steps.length >= 0.4);
  if (formHeavy && (director.highlight.style !== 'brackets' || director.pacing.preset !== 'tutorial-calm')) {
    issues.push({
      code: 'form_input_streak',
      severity: 'info',
      message: 'Multiple form-input steps detected; recommend corner "brackets" highlight and "tutorial-calm" pacing.',
    });
    if (director.highlight.style !== 'brackets') directorPatch.highlight = { style: 'brackets' };
    if (director.pacing.preset !== 'tutorial-calm') directorPatch.pacing = { preset: 'tutorial-calm' };
  }

  const suggestedPatch = {};
  if (rootPatch.title !== undefined) suggestedPatch.title = rootPatch.title;
  if (rootPatch.description !== undefined) suggestedPatch.description = rootPatch.description;
  if (Object.keys(directorPatch).length) suggestedPatch.director = directorPatch;
  if (stepPatchMap.size) suggestedPatch.steps = Array.from(stepPatchMap.values());

  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const item of issues) {
    if (item.severity === 'error') errorCount += 1;
    else if (item.severity === 'warning') warningCount += 1;
    else infoCount += 1;
  }

  const score = clamp(100 - errorCount * 20 - warningCount * 8 - infoCount * 3, 0, 100);
  return {
    score,
    summary: { stepCount: steps.length, errorCount, warningCount, infoCount },
    issues,
    suggestedPatch,
  };
}
