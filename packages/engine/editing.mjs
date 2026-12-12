import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createSession, normalizeCameraBlock, normalizeScript, updateStep } from '../core/model.js';
import { buildTimeline, planCameraTrack } from '../core/motion-engine.js';
import { normalizeDirector } from '../core/director.js';
import { readProject, writeProject, writeAsset, resolveProjectAsset } from './workspace.mjs';

export function mutateProject(projectPath, options, change) {
  const { project, projectDir } = readProject(projectPath);
  if (options?.expectedRevision !== undefined && options.expectedRevision !== project.revision) throw new Error('The project changed. Reload before editing.');
  const next = change(project) || project;
  const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: options?.updatedBy || 'mcp' });
  return { projectId: saved.projectId, revision: saved.revision, project: saved };
}
export function setScriptBlocks(projectPath, options = {}) {
  return mutateProject(projectPath, options, (project) => {
    if (!Array.isArray(options.blocks) || options.blocks.length > 400) throw new Error('Provide up to 400 script blocks.');
    const old = new Map(project.script.blocks.map((block) => [block.id, block])), seen = new Set();
    const blocks = options.blocks.map((block) => {
      if ((block.sceneId || project.production.mode === 'legacy') && !project.tracks.visual.some((scene) => scene.id === block.sceneId)) throw new Error('Bind every script block to an existing visual scene.');
      const id = block.id || `blk_${randomUUID().replaceAll('-', '')}`;
      if (seen.has(id)) throw new Error('Script block IDs must be unique.'); seen.add(id);
      return { ...old.get(id), ...block, id };
    });
    project.script = normalizeScript({ ...project.script, ...options.script, blocks: options.merge ? [
      ...project.script.blocks.filter((block) => !seen.has(block.id)), ...blocks,
    ] : blocks });
  });
}
export function setTeleprompterScript(projectPath, options = {}) {
  return mutateProject(projectPath, options, (project) => {
    const blocks = options.blocks || project.script.blocks;
    if (blocks.some((block) => !project.tracks.visual.some((scene) => scene.id === block.sceneId))) throw new Error('Teleprompter blocks must match existing scenes.');
    project.script = normalizeScript({ ...project.script, blocks, teleprompter: { ...project.script.teleprompter, enabled: true,
      ...options.teleprompter, ...(options.mode ? { dubbingMode: options.mode } : {}) } });
  });
}
export function planCameraClusters(projectPath, options = {}) {
  return mutateProject(projectPath, options, (project) => {
    project.director = normalizeDirector({ ...project.director, cameraPolicy: { ...project.director?.cameraPolicy, ...options.policy,
      ...(options.mode ? { mode: options.mode } : {}) } });
    const manual = options.blocks ? options.blocks.map((block) => normalizeCameraBlock({ ...block, source: 'manual' }))
      : project.tracks.camera.filter((block) => block.source === 'manual');
    project.tracks.camera = planCameraTrack(buildTimeline(project).scenes, project.director.cameraPolicy, manual);
  });
}
export function updateInputStep(projectPath, options = {}) {
  return mutateProject(projectPath, options, (project) => {
    const step = options.stepId ? project.steps.find((step) => step.id === options.stepId) : project.steps[(options.stepIndex || 1) - 1];
    if (!step?.input) throw new Error('Select an input step.');
    const input = { ...step.input, ...(options.input || {}), masked: step.input.masked,
      ...(options.typedText !== undefined ? { typedText: options.typedText, edited: true } : {}),
      ...(options.charDelayMs !== undefined ? { charDelayMs: options.charDelayMs } : {}),
      ...(options.renderMode ? { renderMode: options.renderMode } : {}) };
    return updateStep(createSession(project), step.id, { input }).session;
  });
}
export function setWebcamLayout(projectPath, options = {}) {
  return mutateProject(projectPath, options, (project) => {
    const targets = project.tracks.webcam.filter((track) => !options.trackId || track.id === options.trackId);
    if (!targets.length) throw new Error('Record or attach a camera track first.');
    const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    for (const track of targets) {
      if (options.mask && !['circle', 'rounded-rect', 'none', 'portrait'].includes(options.mask)) throw new Error('Unsupported webcam mask.');
      const layout = { ...track.layout, ...options.layout };
      if (layout.defaultCorner && !corners.includes(layout.defaultCorner)) throw new Error('Unsupported camera corner.');
      if (layout.sizeFraction !== undefined && (layout.sizeFraction < .08 || layout.sizeFraction > .8)) throw new Error('Camera size must be between 0.08 and 0.8.');
      track.layout = layout; if (options.mask) track.mask = options.mask;
    }
  });
}
export async function setBgmAndSfx(projectPath, options = {}) {
  const initial = readProject(projectPath);
  const expectedRevision = options.expectedRevision ?? initial.project.revision;
  let imported;
  let sourceBgmPath = options.bgmPath;
  if (!sourceBgmPath && options.bgmTrackId) {
    const { resolveBgmFile } = await import('./assets-library.mjs');
    const resolved = await resolveBgmFile(options.bgmTrackId, { configDir: options.configDir, ffprobe: options.ffprobe });
    sourceBgmPath = resolved.filePath;
  }
  if (sourceBgmPath) {
    const { projectDir } = readProject(projectPath), { probeMedia } = await import('./render/media.mjs');
    const info = await probeMedia(sourceBgmPath, options), ext = extname(sourceBgmPath).slice(1).toLowerCase();
    if (!['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(ext)) throw new Error('Choose a supported audio file.');
    imported = { id: `bgm_${randomUUID().replaceAll('-', '')}`, src: writeAsset(projectDir, 'audio/bgm', readFileSync(sourceBgmPath), ext, 'bgm'),
      ...(options.bgmTrackId ? { trackId: options.bgmTrackId } : {}),
      startMs: 0, durationMs: info.durationMs, baseVolume: options.volume ?? .22, duckingDb: options.duckingDb ?? -14, loop: true };
  }
  return mutateProject(projectPath, { ...options, expectedRevision }, (project) => {
    if (imported) project.tracks.audio.bgm = [imported];
    if (options.bgm) {
      if (!Array.isArray(options.bgm)) throw new Error('BGM must be an array.');
      for (const track of options.bgm) resolveProjectAsset(initial.projectDir, track.src);
      project.tracks.audio.bgm = options.bgm;
    }
    if (options.duckingDb !== undefined) {
      if (options.duckingDb < -40 || options.duckingDb > 0) throw new Error('Ducking must be between -40 and 0 dB.');
      for (const track of project.tracks.audio.bgm) track.duckingDb = options.duckingDb;
    }
    if (options.sfx) project.director = normalizeDirector({ ...project.director, sfx: { ...project.director?.sfx, ...options.sfx } });
  });
}
export function dubbingStatus(projectPath) {
  const { project } = readProject(projectPath);
  return { projectId: project.projectId, revision: project.revision, blocks: project.script.blocks.map((block) => ({
    id: block.id, sceneId: block.sceneId, dubbingStatus: block.dubbingStatus, takeId: block.takeId || null, takes: block.takes.length,
  })), pending: project.script.blocks.filter((block) => block.dubbingStatus === 'pending').length };
}
