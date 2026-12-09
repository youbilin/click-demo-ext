import { applyExportPreset, makeExportPreset } from './export-presets.js';
import { WORKFLOW_PRESET_IDS } from './model.js';

const STYLES = {
  product: {
    director: {
      aspectRatio: '16:9',
      backdrop: { preset: 'pearl', padding: 32, radius: 16, shadow: true, windowChrome: true },
      pacing: { preset: 'apple-keynote', speed: 1 },
      highlight: { style: 'outline', color: '#0066cc', strokeWidth: 2, radius: 8, pulse: false },
      cursor: { preset: 'macos-dark', motionBlur: false },
      callout: { style: 'floating', theme: 'light-frosted' },
    },
    formats: ['html', 'mp4'],
  },
  tutorial: {
    director: {
      aspectRatio: 'auto',
      backdrop: { preset: 'pearl', padding: 24, radius: 12, shadow: true, windowChrome: true },
      pacing: { preset: 'tutorial-calm', speed: 1 },
      highlight: { style: 'brackets', color: '#0066cc', pulse: false },
      cursor: { preset: 'macos-dark', motionBlur: false },
      callout: { style: 'both', theme: 'light-frosted' },
    },
    guided: true,
    formats: ['html', 'mp4', 'markdown'],
  },
  article: {
    director: {
      aspectRatio: 'auto',
      backdrop: { preset: 'none', padding: 0, radius: 0, shadow: false, windowChrome: false },
      pacing: { preset: 'tutorial-calm', speed: 1 },
      spotlight: { enabled: false },
      highlight: { style: 'outline', color: '#0066cc', pulse: false },
      cursor: { preset: 'macos-dark', hideIdle: true, motionBlur: false },
      callout: { style: 'bar', theme: 'light-frosted' },
    },
    stageStyle: 'bleed',
    crop: 'focus',
    formats: ['markdown', 'html'],
  },
};

export function getWorkflowPreset(id = 'product') {
  const key = WORKFLOW_PRESET_IDS.includes(id) ? id : 'product';
  return makeExportPreset(key, {
    motion: 'smooth', quality: 'balanced', theme: 'auto', showLabels: true, verify: true,
    ...STYLES[key],
  }, key);
}

/** Change presentation only. Step content, geometry, timing and audio stay intact. */
export function applyWorkflowPreset(session, id) {
  const preset = getWorkflowPreset(id);
  return { ...applyExportPreset(session, preset), workflowPreset: preset.id };
}

/** The native recorder reads this same normalized style from local preferences. */
export function workflowSettings(id) {
  const preset = getWorkflowPreset(id);
  return {
    workflowPreset: preset.id,
    workflowStyle: { motion: preset.motion, stageStyle: preset.stageStyle, director: preset.director },
  };
}
