import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, projectKey, SCENE_THEMES } from '../core/model.js';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset, writeProject } from './workspace.mjs';
import { BUILTIN_SKILLS_ROOT, listAllVisualSkills, resolveSkillEntry, validateSceneHtml } from './assets-library.mjs';

export const SKILLS_ROOT = BUILTIN_SKILLS_ROOT;
export function listVisualSkills(options = {}) {
  return listAllVisualSkills(options);
}
export function skillManifest(id, options = {}) {
  return resolveSkillEntry(id, options).manifest;
}

function validate(value, schema, path = 'props') {
  if (schema.enum && !schema.enum.includes(value)) throw new Error(`${path} must be one of ${schema.enum.join(', ')}.`);
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object.`);
    for (const key of schema.required || []) if (value[key] === undefined) throw new Error(`${path}.${key} is required.`);
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Invalid property key.');
      if (!schema.properties[key]) { if (schema.additionalProperties === false) throw new Error(`${path}.${key} is not supported.`); }
      else validate(item, schema.properties[key], `${path}.${key}`);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length > (schema.maxItems || 1000)) throw new Error(`${path} has an invalid item count.`);
    value.forEach((item, index) => validate(item, schema.items, `${path}[${index}]`));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length > (schema.maxLength || 16000)) throw new Error(`${path} must be a bounded string.`);
  } else if (schema.type === 'number' && (!Number.isFinite(value) || value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) throw new Error(`${path} is out of range.`);
}

export function validateSceneSource(source) {
  return validateSceneHtml(source);
}

function insert(project, scene, { index, replaceSceneId } = {}) {
  if (replaceSceneId) {
    const at = project.tracks.visual.findIndex((item) => item.id === replaceSceneId); if (at < 0) throw new Error('Scene to replace does not exist.');
    scene.id = replaceSceneId; project.tracks.visual[at] = scene;
  } else project.tracks.visual.splice(Math.max(0, Math.min(project.tracks.visual.length, index ?? project.tracks.visual.length)), 0, scene);
  return createProject(project);
}

export function prepareCodeScene(projectPath, { source, props = {}, durationMs = 4000, theme, assets = [], ...options }) {
  validateSceneSource(source);
  const { project, projectDir } = readProject(projectPath);
  if (options.expectedRevision !== undefined && options.expectedRevision !== project.revision) throw new Error('The project changed. Reload before adding a scene.');
  const id = projectKey(options.replaceSceneId) || `scn_${randomUUID().replaceAll('-', '')}`;
  const folder = `scenes/${id}/version_${randomUUID().replaceAll('-', '')}`;
  // A new asset directory for each version preserves old checkpoint media.
  const entry = writeAsset(projectDir, folder, Buffer.from(source), 'html', 'scene');
  for (const item of assets) {
    const name = String(item.name || '').replaceAll('\\', '/');
    if (!name || name.startsWith('/') || name.includes(':') || name.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error('Invalid scene asset name.');
    const match = /^data:(image\/(?:png|jpeg|webp)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(item.dataUrl || '');
    if (!match) throw new Error('Scene assets must be inline images, audio or video.');
    const bytes = Buffer.from(match[2], 'base64'); if (bytes.length > 48 * 1024 * 1024) throw new Error('Scene asset exceeds 48MB.');
    atomicWrite(resolveProjectAsset(projectDir, `${folder}/assets/${name}`), bytes);
  }
  const scene = { id, type: 'code-scene', entry, props: structuredClone(props), durationMs: Math.max(1, Math.min(3600000, Number(durationMs) || 4000)),
    assetsBase: `${folder}/assets/`,
    theme: SCENE_THEMES.includes(theme) ? theme : project.canvas.theme, ...(options.skillId ? { skillId: options.skillId } : {}) };
  const next = insert(project, scene, options);
  return { project: next, projectDir, baseRevision: project.revision, sceneId: id, entry };
}
function commitPrepared(prepared, options) {
  const { project, projectDir, baseRevision, sceneId: id, entry } = prepared;
  const saved = writeProject(projectDir, project, { expectedRevision: baseRevision, updatedBy: options.updatedBy || 'scene-authoring' });
  return { sceneId: id, entry, revision: saved.revision, projectId: saved.projectId, validation: { static: true, keyframesRequired: true } };
}

export function addCodeScene(projectPath, options) { return commitPrepared(prepareCodeScene(projectPath, options), options); }

export async function addCodeSceneChecked(projectPath, options) {
  const prepared = prepareCodeScene(projectPath, options), { openStage } = await import('./render/stage-composer.mjs');
  const { buildTimeline } = await import('../core/motion-engine.js');
  const { outputTimeForSource } = await import('../core/time-edits.js');
  const stage = await openStage(prepared, { width: options.previewWidth || 960, height: options.previewHeight || 540, signal: options.signal });
  const timing = buildTimeline(stage.project).scenes.find((scene) => scene.id === prepared.sceneId), images = [];
  try {
    for (const progress of [.15, .5, .85]) {
      const timeMs = outputTimeForSource(timing.startMs + timing.durationMs * progress, buildTimeline(stage.project).cuts);
      await stage.seek(timeMs); const bytes = await stage.screenshot();
      const src = writeAsset(prepared.projectDir, 'exports/keyframes', bytes, 'png', 'preflight');
      images.push({ progress, timeMs, src, path: resolveProjectAsset(prepared.projectDir, src), bytes, mimeType: 'image/png' });
    }
    await stage.seek(images[0].timeMs); const repeat = await stage.screenshot();
    if (!repeat.equals(images[0].bytes)) throw new Error('Scene is not deterministic after reverse seeking. Derive every frame from timeMs.');
    if (stage.blockedRequests.length) throw new Error('Scene attempted to load unapproved external assets.');
    const result = commitPrepared(prepared, options);
    return { ...result, validation: { static: true, deterministic: true, keyframesRequired: false, keyframes: 3 }, images };
  } finally { await stage.close(); }
}

function collectSkillAssets(skillDir) {
  const assetsDir = join(skillDir, 'assets');
  if (!existsSync(assetsDir)) return [];
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm' };
  const out = [];
  const walk = (dir, prefix = '') => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (statSync(full).isDirectory()) { walk(full, rel); continue; }
      const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
      if (!mime[ext]) continue;
      out.push({ name: rel, dataUrl: `data:${mime[ext]};base64,${readFileSync(full).toString('base64')}` });
    }
  };
  walk(assetsDir);
  return out;
}

export async function addPresetSceneChecked(projectPath, { skillId, props = {}, durationMs, ...options }) {
  const resolved = resolveSkillEntry(skillId, options);
  validate(props, resolved.manifest.propsSchema);
  const assets = [...collectSkillAssets(resolved.dir), ...(options.assets || [])];
  return { ...await addCodeSceneChecked(projectPath, { ...options, skillId: resolved.manifest.id, assets,
    source: readFileSync(resolved.entryFile, 'utf8'), props, durationMs: durationMs ?? resolved.manifest.durationMs }), skillId: resolved.manifest.id };
}

export function addPresetScene(projectPath, { skillId, props = {}, durationMs, ...options }) {
  const resolved = resolveSkillEntry(skillId, options);
  validate(props, resolved.manifest.propsSchema);
  const assets = [...collectSkillAssets(resolved.dir), ...(options.assets || [])];
  return { ...addCodeScene(projectPath, { ...options, skillId: resolved.manifest.id, assets,
    source: readFileSync(resolved.entryFile, 'utf8'), props, durationMs: durationMs ?? resolved.manifest.durationMs }), skillId: resolved.manifest.id };
}
