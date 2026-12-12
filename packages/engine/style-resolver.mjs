/**
 * ClickVideo v4 Style Resolver & Brand Override Engine.
 *
 * Resolves a Style Skill (builtin or ~/.clickvideo/styles/<id>/) merged with project-level
 * `brandOverride`, automatically deriving WCAG 2.1 compliant `accentOnDark`, `accentOnLight`,
 * and `inkOnAccent` (>= 4.5:1 contrast), compiling CSS variables & capture-step `styleSkin`.
 */

import { createProject, normalizeBrandOverride } from '../core/model.js';
import { normalizeStyleSkin } from '../core/director.js';
import { listAllStyleSkills, resolveStyleSkill } from './assets-library.mjs';

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function hexToRgb(hex) {
  const m = HEX_RE.exec(String(hex || '').trim());
  if (!m) return null;
  const raw = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const ch = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`.toUpperCase();
}

function rgbToHsl({ r, g, b }) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  return { h, s, l };
}

function hslToRgb({ h, s, l }) {
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  };
}

export function relativeLuminance(hex) {
  const rgb = typeof hex === 'string' ? hexToRgb(hex) : hex;
  if (!rgb) return 0;
  const ch = [rgb.r, rgb.g, rgb.b].map((v) => {
    const s = Math.max(0, Math.min(1, v / 255));
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Adjusts `fgHex` lightness in HSL space until contrast against `bgHex` reaches >= `minRatio` (default 4.5).
 */
export function ensureContrast(fgHex, bgHex, minRatio = 4.5) {
  if (!HEX_RE.test(fgHex || '') || !HEX_RE.test(bgHex || '')) return fgHex;
  if (contrastRatio(fgHex, bgHex) >= minRatio) return fgHex.toUpperCase();
  const bgLum = relativeLuminance(bgHex);
  const hsl = rgbToHsl(hexToRgb(fgHex));
  const lighten = bgLum < 0.35;
  let lo = lighten ? hsl.l : 0.02;
  let hi = lighten ? 0.98 : hsl.l;
  let best = fgHex;
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) / 2;
    const cand = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: mid }));
    if (contrastRatio(cand, bgHex) >= minRatio) {
      best = cand;
      if (lighten) hi = mid; else lo = mid;
    } else if (lighten) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best;
}

export function pickInkOnAccent(accentHex) {
  const darkInk = '#090D16';
  const lightInk = '#FFFFFF';
  return contrastRatio(darkInk, accentHex) >= contrastRatio(lightInk, accentHex) ? darkInk : lightInk;
}

/**
 * Resolves a complete runtime Style object for a project (Style Skill + contrast-safe brandOverride).
 */
export function resolveProjectStyle(project, { styleId, brandOverride, configDir } = {}) {
  const id = styleId || project?.canvas?.theme || 'obsidian-glass';
  let resolved;
  try {
    resolved = resolveStyleSkill(id, { configDir });
  } catch {
    resolved = resolveStyleSkill('obsidian-glass', { configDir });
  }
  const base = structuredClone(resolved.manifest);
  const override = normalizeBrandOverride(brandOverride !== undefined ? brandOverride : project?.canvas?.brandOverride);

  let accentOnDark = base.grounds.primary.accent;
  let accentOnLight = base.grounds.contrast?.accent || base.grounds.primary.accent;
  let inkOnAccent = pickInkOnAccent(base.grounds.primary.accent);

  if (override?.enabled) {
    const rawAccent = override.accent || override.primary;
    if (rawAccent) {
      accentOnDark = ensureContrast(rawAccent, '#090D16', 4.5);
      accentOnLight = ensureContrast(rawAccent, '#F5F5F7', 4.5);
      inkOnAccent = pickInkOnAccent(rawAccent);
      for (const key of ['primary', 'alt', 'contrast', 'accent']) {
        const g = base.grounds[key];
        if (!g) continue;
        const isDark = relativeLuminance(g.bg) < 0.35;
        if (key === 'accent') {
          g.bg = rawAccent;
          g.ink = inkOnAccent;
          g.muted = inkOnAccent === '#090D16' ? '#2A2518' : '#E2E8F0';
          g.surface = inkOnAccent === '#090D16' ? '#FFF8E6' : '#1E293B';
          g.accent = inkOnAccent;
          g.line = inkOnAccent === '#090D16' ? '#8A6D1D' : '#475569';
        } else {
          g.accent = ensureContrast(rawAccent, g.bg, 4.5);
          if (override.secondaryAccent && key === 'alt') {
            g.accent = ensureContrast(override.secondaryAccent, g.bg, 4.5);
          }
          if (override.surface && key === 'primary') {
            g.surface = override.surface;
          }
          g.mark = isDark ? accentOnDark : accentOnLight;
        }
      }
      if (base.captureSkin) {
        const capDark = !base.captureSkin.light;
        base.captureSkin.highlightColor = capDark ? accentOnDark : accentOnLight;
      }
      if (base.caption) {
        base.caption.accentColor = accentOnDark;
      }
    }
    if (override.brandName) base.brandName = override.brandName;
    if (override.logoSrc) base.logoSrc = override.logoSrc;
    if (override.watermarkCorner) base.watermarkCorner = override.watermarkCorner;
  }

  const primary = base.grounds.primary;
  const cssVars = {
    '--cv-bg': primary.bg,
    '--cv-surface': primary.surface,
    '--cv-ink': primary.ink,
    '--cv-muted': primary.muted,
    '--cv-accent': primary.accent,
    '--cv-line': primary.line,
    '--cv-danger': primary.danger,
    '--cv-mark': primary.mark,
    '--cv-ink-on-accent': inkOnAccent,
    '--cv-radius': `${base.surface?.radiusPx ?? 16}px`,
    '--cv-font-display': base.typography?.display || "'Inter', 'Noto Sans SC', sans-serif",
    '--cv-font-body': base.typography?.body || "'Inter', 'Noto Sans SC', sans-serif",
    '--cv-font-mono': base.typography?.mono || "'JetBrains Mono', monospace",
  };

  const compiledCaptureSkin = normalizeStyleSkin({
    ...(base.captureSkin || {}),
    styleId: base.id,
    light: base.captureSkin?.light ?? (relativeLuminance(primary.bg) > 0.45),
    backdropStops: base.captureSkin?.backdropStops || [primary.bg, primary.surface, primary.bg],
    highlightColor: base.captureSkin?.highlightColor || primary.accent,
    captionAccent: base.caption?.accentColor || primary.accent,
  });

  return {
    ...base,
    source: resolved.source,
    brandOverride: override,
    derivedColors: { accentOnDark, accentOnLight, inkOnAccent },
    cssVars,
    captureSkin: compiledCaptureSkin,
  };
}

/**
 * Applies a Style Skill (+ optional brandOverride) across the entire project:
 * canvas.theme, unlocked code-scenes, capture-step director.styleSkin & backdrop 'style-auto',
 * highlight/caption accent, and Score Engine auto preset.
 */
export function applyStylePresetToProject(inputProject, {
  styleId,
  brandOverride,
  configDir,
  syncScenes = true,
  syncCapture = true,
  syncScore = true,
  syncCaptions = true,
} = {}) {
  const project = createProject(inputProject);
  const resolved = resolveProjectStyle(project, { styleId, brandOverride, configDir });

  project.canvas.theme = resolved.id;
  if (brandOverride !== undefined) {
    const norm = normalizeBrandOverride(brandOverride);
    if (norm) project.canvas.brandOverride = norm;
    else delete project.canvas.brandOverride;
  }

  if (syncScenes) {
    for (const scene of project.tracks.visual) {
      if (scene.type === 'code-scene' && !scene.lockTheme) {
        scene.theme = resolved.id;
      }
    }
  }

  if (!project.director || typeof project.director !== 'object') project.director = {};

  if (syncCapture && resolved.captureSkin) {
    project.director.styleSkin = resolved.captureSkin;
    project.director.backdrop = {
      ...(project.director.backdrop || {}),
      preset: 'style-auto',
    };
    project.director.highlight = {
      ...(project.director.highlight || {}),
      style: resolved.captureSkin.highlightStyle,
      color: resolved.captureSkin.highlightColor,
    };
    project.director.callout = {
      ...(project.director.callout || {}),
      theme: resolved.captureSkin.calloutTheme,
      accentColor: resolved.captureSkin.highlightColor,
    };
    project.director.cursor = {
      ...(project.director.cursor || {}),
      preset: resolved.captureSkin.cursorPreset,
    };
  }

  if (syncCaptions && resolved.caption) {
    project.director.captionStyle = {
      ...(project.director.captionStyle || {}),
      template: resolved.caption.template || 'apple-glass',
      accentColor: resolved.caption.accentColor || resolved.derivedColors.accentOnDark,
      position: resolved.caption.position || 'bottom-center',
    };
  }

  if (syncScore) {
    project.tracks.audio.score = {
      ...(project.tracks.audio.score || {}),
      enabled: project.tracks.audio.score?.enabled !== false,
      preset: 'auto',
      key: resolved.music?.key || 'Dm',
      bpm: resolved.music?.bpm || 104,
      chapterArc: project.tracks.audio.score?.chapterArc !== false,
      transitionSfxMode: project.tracks.audio.score?.transitionSfxMode || 'musical-restrained',
    };
  }

  return { project: createProject(project), style: resolved };
}

export { listAllStyleSkills, resolveStyleSkill };
