import { randomUUID } from 'node:crypto';
import { createProject } from '../core/model.js';
import { buildTimeline } from '../core/motion-engine.js';
import { editVisualTrack } from '../core/editor-operations.js';
import { readProject, writeProject, resolveProjectAsset } from './workspace.mjs';
import { probeMedia } from './render/media.mjs';

/** Immutable source takes remain available when a creator records a replacement. */
export async function attachDubbingTake(projectPath, options = {}) {
  const { project, projectDir } = readProject(projectPath);
  if (options.expectedRevision !== project.revision) throw new Error('The project changed. Reload before attaching the take.');
  if (!/^audio\/voice\//.test(options.audioSrc || '')) throw new Error('Choose an imported microphone track.');
  const audio = await probeMedia(resolveProjectAsset(projectDir, options.audioSrc));
  if (!audio.streams.some((stream) => stream.codec_type === 'audio') || audio.durationMs < 100 || audio.durationMs > 1800000) throw new Error('Take requires 0.1 to 1800 seconds of audio.');
  if (options.webcamSrc) { if (!/^camera\//.test(options.webcamSrc)) throw new Error('Choose an imported webcam track.'); const camera = await probeMedia(resolveProjectAsset(projectDir, options.webcamSrc)); if (!camera.streams.some((stream) => stream.codec_type === 'video')) throw new Error('Camera take must contain video.'); }
  const continuous = options.mode === 'continuous', blocks = project.script.blocks.filter((block) => continuous || block.id === options.blockId);
  if (!blocks.length) throw new Error('Write a script block before recording.');
  const takeId = `take_${randomUUID().replaceAll('-', '')}`, voiceId = `vo_${takeId}`, durationMs = audio.durationMs;
  const previousVoices = new Set(blocks.map((block) => block.voiceoverId).filter(Boolean));
  const previousTakes = new Set(blocks.map((block) => block.takeId).filter(Boolean));
  project.tracks.audio.voiceovers = project.tracks.audio.voiceovers.filter((voice) => !previousVoices.has(voice.id));
  project.tracks.webcam = project.tracks.webcam.filter((track) => !previousTakes.has(track.takeId) && !blocks.some((block) => block.id === track.blockId));
  project.tracks.captions = project.tracks.captions.filter((cue) => !previousVoices.has(cue.voiceoverId));
  const before = buildTimeline(project), sceneId = continuous ? null : blocks[0].sceneId;
  let next = editVisualTrack(project, (scenes) => {
    const scene = continuous ? scenes.at(-1) : scenes.find((scene) => scene.id === sceneId); if (!scene) return;
    const timing = before.scenes.find((item) => item.id === scene.id), desired = continuous ? Math.max(timing.endMs - timing.startMs, durationMs + 250 - timing.startMs) : durationMs + 370;
    if (scene.type === 'capture-step') scene.holdMs = Math.max(450, desired - timing.durationMs); else scene.durationMs = Math.max(100, desired);
  });
  const timing = buildTimeline(next).scenes.find((item) => item.id === sceneId), startMs = continuous ? 0 : timing.startMs + 120;
  next.tracks.audio.voiceovers.push({ id: voiceId, src: options.audioSrc, origin: 'recorded', sceneId, blockId: continuous ? null : blocks[0].id, takeId, offsetMs: continuous ? 0 : 120, startMs, durationMs, volume: 1 });
  if (options.webcamSrc) next.tracks.webcam.push({ id: `cam_${takeId}`, src: options.webcamSrc, sceneId, blockId: continuous ? null : blocks[0].id, takeId, startMs, endMs: startMs + durationMs, durationMs, mask: 'circle', layout: { defaultCorner: 'bottom-right', sizeFraction: .22, autoDodgeTarget: true } });
  for (const block of next.script.blocks.filter((block) => blocks.some((row) => row.id === block.id))) {
    const retaken = block.takes.length > 0; block.takes.push({ id: takeId, audioSrc: options.audioSrc, webcamSrc: options.webcamSrc || null, durationMs, createdAt: Date.now(), mode: continuous ? 'continuous' : 'scene-by-scene' }); block.takeId = takeId; block.voiceoverId = voiceId; block.dubbingStatus = retaken ? 'retaken' : 'recorded';
  }
  next = createProject(next); const saved = writeProject(projectDir, next, { expectedRevision: project.revision, updatedBy: 'dubbing' });
  return { project: saved, takeId, trackId: voiceId, durationMs };
}
