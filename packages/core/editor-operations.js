import { createProject, projectKey } from './model.js';
import { buildTimeline } from './motion-engine.js';
import { normalizeTimeCuts } from './time-edits.js';

/** Keep scene-bound narration/captions/takes attached when V1 changes. */
export function editVisualTrack(input, edit) {
  const previous = createProject(input), before = buildTimeline(previous), project = createProject(input);
  edit(project.tracks.visual);
  const ids = new Set(project.tracks.visual.map((scene) => scene.id));
  project.script.blocks = project.script.blocks.filter((block) => ids.has(block.sceneId));
  project.tracks.audio.voiceovers = project.tracks.audio.voiceovers.filter((voice) => !voice.sceneId || ids.has(voice.sceneId));
  project.tracks.webcam = project.tracks.webcam.filter((track) => !track.sceneId || ids.has(track.sceneId));
  const voices = new Set(project.tracks.audio.voiceovers.map((voice) => voice.id));
  project.tracks.captions = project.tracks.captions.filter((cue) => (!cue.sceneId || ids.has(cue.sceneId)) && (!cue.voiceoverId || voices.has(cue.voiceoverId)));
  const next = createProject(project), after = buildTimeline(next), oldScenes = new Map(before.scenes.map((scene) => [scene.id, scene])), newScenes = new Map(after.scenes.map((scene) => [scene.id, scene]));
  const mapTime = (time, end = false) => {
    const source = before.scenes.find((scene) => end ? time > scene.startMs && time <= scene.endMs : time >= scene.startMs && time < scene.endMs), target = source && newScenes.get(source.id);
    return target ? target.startMs + Math.min(target.endMs - target.startMs, Math.max(0, time - source.startMs)) : Math.min(after.sourceTotalMs, time);
  };
  const voiceOffsets = new Map();
  for (const voice of next.tracks.audio.voiceovers) {
    const old = oldScenes.get(voice.sceneId), scene = newScenes.get(voice.sceneId);
    if (old && scene) { const previousStart = voice.startMs || 0; voice.offsetMs ??= Math.max(0, previousStart - old.startMs); voice.startMs = scene.startMs + voice.offsetMs; voiceOffsets.set(voice.id, voice.startMs - previousStart); }
  }
  for (const cue of next.tracks.captions) {
    const delta = voiceOffsets.get(cue.voiceoverId) ?? (cue.sceneId && oldScenes.has(cue.sceneId) && newScenes.has(cue.sceneId) ? newScenes.get(cue.sceneId).startMs - oldScenes.get(cue.sceneId).startMs : 0);
    cue.startMs += delta; cue.endMs += delta;
    for (const word of cue.words || []) { word.startMs += delta; word.endMs += delta; }
  }
  for (const track of next.tracks.webcam) {
    const old = oldScenes.get(track.sceneId), scene = newScenes.get(track.sceneId);
    if (old && scene) { const delta = scene.startMs - old.startMs; track.startMs += delta; track.endMs += delta; }
  }
  next.tracks.camera = next.tracks.camera.filter((block) => block.source === 'manual' && before.scenes.some((scene) => newScenes.has(scene.id) && block.startMs < scene.endMs && block.endMs > scene.startMs)).map((block) => ({ ...block,
    startMs: mapTime(block.startMs), endMs: Math.max(mapTime(block.startMs) + 1, mapTime(block.endMs, true)), keyframes: block.keyframes.map((frame) => ({ ...frame, timeMs: mapTime(frame.timeMs, frame.timeMs === block.endMs) })) }));
  const cuts = [];
  for (const cut of next.director?.timelineCuts || []) for (const scene of before.scenes) {
    const target = newScenes.get(scene.id), startMs = Math.max(scene.startMs, cut.startMs), endMs = Math.min(scene.endMs, cut.endMs);
    if (target && endMs > startMs) cuts.push({ ...cut, startMs: target.startMs + startMs - scene.startMs, endMs: Math.min(target.endMs, target.startMs + endMs - scene.startMs) });
  }
  if (next.director?.timelineCuts) next.director.timelineCuts = normalizeTimeCuts(cuts, after.sourceTotalMs);
  return createProject(next);
}
export function reorderVisualScene(project, id, targetIndex) {
  return editVisualTrack(project, (scenes) => { const index = scenes.findIndex((scene) => scene.id === id); if (index < 0) return; const [scene] = scenes.splice(index, 1); scenes.splice(Math.max(0, Math.min(scenes.length, targetIndex)), 0, scene); });
}
export function deleteVisualScene(project, id) { return editVisualTrack(project, (scenes) => { const index = scenes.findIndex((scene) => scene.id === id); if (index >= 0) scenes.splice(index, 1); }); }
export function resizeVisualScene(project, id, totalMs) {
  return editVisualTrack(project, (scenes) => { const scene = scenes.find((scene) => scene.id === id); if (!scene) return;
    if (scene.type === 'capture-step') scene.holdMs = Math.max(0, totalMs - scene.durationMs); else scene.durationMs = Math.max(100, totalMs);
  });
}
export function splitVisualScene(project, id, localMs, newId) {
  const next = createProject(project), timeline = buildTimeline(next), index = next.tracks.visual.findIndex((scene) => scene.id === id), scene = next.tracks.visual[index], timing = timeline.scenes[index];
  if (!scene || scene.type === 'capture-step' || !Number.isFinite(localMs) || localMs < 100 || localMs > timing.durationMs - 100 || !projectKey(newId) || next.tracks.visual.some((scene) => scene.id === newId)) return next;
  const right = structuredClone(scene), duration = timing.durationMs, cutTime = timing.startMs + localMs;
  right.id = newId; right.durationMs = duration - localMs; scene.durationMs = localMs;
  scene.fixedDuration = right.fixedDuration = true;
  if (scene.type === 'video-clip') right.trimStartMs = (scene.trimStartMs || 0) + localMs * (scene.playbackRate || 1);
  else { scene.originalDurationMs ||= duration; right.originalDurationMs = scene.originalDurationMs; right.sourceOffsetMs = (scene.sourceOffsetMs || 0) + localMs; }
  next.tracks.visual.splice(index + 1, 0, right);
  const rightVoices = new Map();
  for (const voice of [...next.tracks.audio.voiceovers]) {
    if (voice.sceneId !== id) continue;
    const end = voice.startMs + voice.durationMs;
    if (voice.startMs >= cutTime) { voice.sceneId = newId; voice.offsetMs = voice.startMs - cutTime; rightVoices.set(voice.id, voice.id); }
    else if (end > cutTime) { const copy = { ...voice, id: `${voice.id}_${newId}`, sceneId: newId, startMs: cutTime, durationMs: end - cutTime, trimStartMs: (voice.trimStartMs || 0) + cutTime - voice.startMs, offsetMs: 0 };
      voice.durationMs = cutTime - voice.startMs; next.tracks.audio.voiceovers.push(copy); rightVoices.set(voice.id, copy.id);
    }
  }
  for (const cue of [...next.tracks.captions]) {
    if (cue.sceneId !== id && !rightVoices.has(cue.voiceoverId)) continue;
    const rightWords = cue.words.filter((word) => word.endMs > cutTime).map((word) => ({ ...word, startMs: Math.max(cutTime, word.startMs) }));
    if (cue.startMs >= cutTime) { cue.sceneId = newId; cue.voiceoverId = rightVoices.get(cue.voiceoverId) || cue.voiceoverId; }
    else if (cue.endMs > cutTime) { const rightCue = { ...cue, id: `${cue.id}_${newId}`, sceneId: newId, voiceoverId: rightVoices.get(cue.voiceoverId) || cue.voiceoverId, startMs: cutTime, words: rightWords, text: rightWords.map((word) => word.word).join('') };
      cue.endMs = cutTime; cue.words = cue.words.filter((word) => word.startMs < cutTime).map((word) => ({ ...word, endMs: Math.min(cutTime, word.endMs) })); cue.text = cue.words.map((word) => word.word).join(''); next.tracks.captions.push(rightCue);
    }
  }
  for (const block of [...next.script.blocks]) {
    if (block.sceneId !== id) continue;
    const words = Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(block.text), (item) => item.segment), split = Math.round(words.length * localMs / duration);
    const rightBlock = { ...structuredClone(block), id: `${block.id}_${newId}`, sceneId: newId, text: words.slice(split).join(''), voiceoverId: rightVoices.get(block.voiceoverId) || null };
    block.text = words.slice(0, split).join(''); next.script.blocks.push(rightBlock);
    if (rightBlock.voiceoverId) { const voice = next.tracks.audio.voiceovers.find((voice) => voice.id === rightBlock.voiceoverId); if (voice) voice.blockId = rightBlock.id; }
  }
  for (const track of [...next.tracks.webcam]) {
    if (track.sceneId !== id) continue;
    if (track.startMs >= cutTime) track.sceneId = newId;
    else if (track.endMs > cutTime) { const copy = { ...structuredClone(track), id: `${track.id}_${newId}`, sceneId: newId, startMs: cutTime, trimStartMs: (track.trimStartMs || 0) + cutTime - track.startMs, durationMs: track.endMs - cutTime }; track.endMs = cutTime; track.durationMs = cutTime - track.startMs; next.tracks.webcam.push(copy); }
  }
  return createProject(next);
}
