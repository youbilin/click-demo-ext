import { normalizeDirector } from './director.js';
import { createId, projectKey } from './model.js';

export const BATCH_FORMATS = ['html', 'mp4', 'markdown'];
export const MAX_EXPORT_PRESETS = 30;

function option(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

export function makeExportPreset(name, settings, id = createId('preset')) {
  const stageStyle = option(settings.stageStyle, ['framed', 'bleed'], 'framed');
  const { aspectRatio, backdrop, cursor, pacing, caption, spotlight, highlight, callout } = normalizeDirector(settings.director, { stageStyle });
  const { windowTitle, ...background } = backdrop;
  return {
    id: projectKey(id) || createId('preset'),
    name: String(name || '').trim().slice(0, 60),
    director: { aspectRatio, backdrop: background, cursor, pacing, caption, spotlight, highlight, callout },
    stageStyle,
    motion: option(settings.motion, ['smooth', 'spring', 'glide', 'snap', 'linear'], 'smooth'),
    quality: option(settings.quality, ['compact', 'balanced', 'high'], 'balanced'),
    theme: option(settings.theme, ['auto', 'dark', 'light'], 'auto'),
    autoplay: settings.autoplay === true,
    guided: settings.guided === true,
    showLabels: settings.showLabels !== false,
    hideFooter: settings.hideFooter === true,
    verify: settings.verify !== false,
    includeAudio: settings.includeAudio !== false,
    formats: Array.isArray(settings.formats) ? BATCH_FORMATS.filter((format) => settings.formats.includes(format)) : [...BATCH_FORMATS],
    crop: option(settings.crop, ['full', 'focus', 'loupe'], 'full'),
  };
}

export function normalizeExportPresets(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim())
    .slice(0, MAX_EXPORT_PRESETS).map((entry) => makeExportPreset(entry.name, entry, entry.id));
}

export function applyExportPreset(session, preset) {
  const existing = normalizeDirector(session.director, { stageStyle: session.stageStyle });
  return {
    ...session, motion: preset.motion, stageStyle: preset.stageStyle,
    director: normalizeDirector({
      ...existing,
      ...preset.director,
      backdrop: { ...preset.director.backdrop, windowTitle: existing.backdrop.windowTitle },
    }, { stageStyle: preset.stageStyle }),
  };
}
