import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, isValidThemeId, normalizeTransition, projectKey, SCENE_THEMES } from '../core/model.js';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset, writeProject } from './workspace.mjs';
import { BUILTIN_SKILLS_ROOT, listAllVisualSkills, resolveSkillEntry, validateSceneHtml } from './assets-library.mjs';

import { prepareProductionScene, sceneFingerprint } from './production.mjs';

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
  else if (schema.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${path} must be a boolean.`);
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
  props = prepareProductionScene({ project, projectDir }, props, source);
  if (project.production.mode !== 'legacy' && props.shotId) durationMs = props.shot.durationMs;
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
  const transition = normalizeTransition(options.transition);
  const scene = {
    id,
    type: 'code-scene',
    entry,
    props: structuredClone(props),
    durationMs: Math.max(1, Math.min(3600000, Number(durationMs) || 4000)),
    assetsBase: `${folder}/assets/`,
    theme: isValidThemeId(theme) ? theme : project.canvas.theme,
    ...(options.skillId ? { skillId: options.skillId } : {}),
    ...(transition ? { transition } : {}),
    ...(options.groundVariant ? { groundVariant: options.groundVariant } : {}),
    ...(options.energyLevel ? { energyLevel: options.energyLevel } : {}),
    ...(options.chapterId ? { chapterId: options.chapterId } : {}),
    ...(options.chapterTitle ? { chapterTitle: options.chapterTitle } : {}),
    ...(Number(options.audioLeadMs) > 0 ? { audioLeadMs: Number(options.audioLeadMs) } : {}),
    ...(Number(options.audioTailMs) > 0 ? { audioTailMs: Number(options.audioTailMs) } : {}),
  };
  if (project.production.mode !== 'legacy' && props.shotId) {
    const block = project.script.blocks.find(b => b.id === props.shot.blockId);
    if (block && !block.sceneId) block.sceneId = options.replaceSceneId || scene.id;
  }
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
    let deterministic = repeat.equals(images[0].bytes);
    if (!deterministic) {
      const { createRequire } = await import('node:module');
      const req = createRequire(new URL('./package.json', import.meta.url));
      const { createCanvas, loadImage } = req('@napi-rs/canvas');
      const [i0, i1] = await Promise.all([loadImage(images[0].bytes), loadImage(repeat)]);
      const w = Math.min(320, i0.width), h = Math.min(180, i0.height);
      const c0 = createCanvas(w, h), c1 = createCanvas(w, h);
      c0.getContext('2d').drawImage(i0, 0, 0, w, h);
      c1.getContext('2d').drawImage(i1, 0, 0, w, h);
      const d0 = c0.getContext('2d').getImageData(0, 0, w, h).data;
      const d1 = c1.getContext('2d').getImageData(0, 0, w, h).data;
      let sum = 0, maxCh = 0;
      for (let i = 0; i < d0.length; i += 4) {
        const dr = Math.abs(d0[i] - d1[i]), dg = Math.abs(d0[i + 1] - d1[i + 1]), db = Math.abs(d0[i + 2] - d1[i + 2]);
        sum += (dr + dg + db) / (3 * 255);
        maxCh = Math.max(maxCh, dr, dg, db);
      }
      const mae = sum / Math.max(1, w * h);
      deterministic = mae < 0.0002 && maxCh <= 8;
    }
    if (!deterministic) throw new Error('Scene is not deterministic after reverse seeking. Derive every frame from timeMs.');
    if (stage.blockedRequests.length) throw new Error('Scene attempted to load unapproved external assets.');
    if (prepared.project.production.mode !== 'legacy') {
      const scene = prepared.project.tracks.visual.find(s => s.id === prepared.sceneId);
      scene.preflightHash = sceneFingerprint(scene, prepared.projectDir);
    }
    if (options.beforeCommit) await options.beforeCommit(prepared);
    options.signal?.throwIfAborted();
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
