import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { reorderVisualScene, resizeVisualScene, deleteVisualScene, splitVisualScene } from '../packages/core/editor-operations.js';
import { renderProjectWithCards } from '../packages/core/render-project.js';
const scene = (id, durationMs = 2000) => ({ id, type: 'code-scene', entry: `scenes/${id}/index.html`, durationMs });
function project() { return createProject({ projectId: 'edit', tracks: { visual: [scene('a'), scene('b'), scene('c')], camera: [{ id: 'manual', source: 'manual', startMs: 2000, endMs: 4000, keyframes: [{ timeMs: 2000, fx: .2, fy: .3, scale: 1.8 }, { timeMs: 4000, fx: .4, fy: .5, scale: 1.8 }] }],
  webcam: [{ id: 'camera', sceneId: 'b', src: 'camera/take.webm', startMs: 2100, endMs: 3100, durationMs: 1000 }], captions: [{ id: 'cue', sceneId: 'b', voiceoverId: 'voice', startMs: 2200, endMs: 3200, text: 'hello', words: [{ word: 'hello', startMs: 2200, endMs: 3200 }] }], audio: { voiceovers: [{ id: 'voice', sceneId: 'b', blockId: 'script', src: 'audio/voice/take.wav', startMs: 2200, durationMs: 1000, offsetMs: 200 }] } }, script: { blocks: [{ id: 'script', sceneId: 'b', voiceoverId: 'voice', text: 'hello world' }] }, director: { timelineCuts: [{ startMs: 2500, endMs: 2800, reason: 'silence' }] } }); }
test('reordering rebinds narration, captions, webcam, cuts and a manual camera at exact scene boundaries', () => {
  const input = project(), next = reorderVisualScene(input, 'b', 0);
  assert.deepEqual(next.tracks.visual.map((scene) => scene.id), ['b', 'a', 'c']);
  assert.equal(next.tracks.audio.voiceovers[0].startMs, 200); assert.equal(next.tracks.captions[0].words[0].startMs, 200); assert.equal(next.tracks.webcam[0].startMs, 100);
  assert.equal(next.tracks.camera[0].startMs, 0); assert.equal(next.tracks.camera[0].endMs, 2000); assert.deepEqual(next.tracks.camera[0].keyframes.map((frame) => frame.timeMs), [0, 2000]);
  assert.deepEqual(next.director.timelineCuts, [{ startMs: 500, endMs: 800, reason: 'silence' }]); assert.equal(buildTimeline(input).totalMs, buildTimeline(next).totalMs); assert.equal(input.tracks.visual[0].id, 'a');
});
test('deleting a scene removes dependent tracks and cuts while retaining unrelated media', () => {
  const next = deleteVisualScene(project(), 'b'); assert.equal(next.script.blocks.length, 0); assert.equal(next.tracks.audio.voiceovers.length, 0); assert.equal(next.tracks.captions.length, 0); assert.equal(next.tracks.webcam.length, 0); assert.equal(next.director.timelineCuts.length, 0);
  assert.equal(buildTimeline(next).sourceTotalMs, 4000); assert.equal(next.tracks.camera.length, 0);
});
test('resize uses source duration and moves later narration without moving cuts across their source scene', () => {
  const next = resizeVisualScene(project(), 'a', 3000); assert.equal(next.tracks.audio.voiceovers[0].startMs, 3200); assert.equal(next.tracks.captions[0].startMs, 3200); assert.equal(next.director.timelineCuts[0].startMs, 3500);
});
test('splitting preserves stage time, continuous media, narration and caption word boundaries', () => {
  const input = project(), next = splitVisualScene(input, 'b', 700, 'b_right'), before = buildTimeline(input), after = buildTimeline(next);
  assert.equal(after.totalMs, before.totalMs); assert.equal(after.scenes.find((scene) => scene.id === 'c').startMs, before.scenes.find((scene) => scene.id === 'c').startMs);
  assert.equal(next.tracks.visual[1].originalDurationMs, 2000); assert.equal(next.tracks.visual[2].sourceOffsetMs, 700);
  const left = next.tracks.audio.voiceovers[0], right = next.tracks.audio.voiceovers[1]; assert.equal(left.durationMs, 500); assert.equal(right.startMs, 2700); assert.equal(right.trimStartMs, 500); assert.equal(left.durationMs + right.durationMs, 1000); assert.equal(right.sceneId, 'b_right');
  assert.equal(next.tracks.captions[0].words[0].endMs, 2700); assert.equal(next.tracks.captions[1].words[0].startMs, 2700); assert.equal(next.script.blocks.length, 2); assert.equal(next.tracks.webcam[1].trimStartMs, 600);
});
test('splitting video uses playback rate and rejects invalid IDs or boundary cuts', () => {
  const input = createProject({ tracks: { visual: [{ id: 'video', type: 'video-clip', src: 'clips/demo.mp4', durationMs: 3000, trimStartMs: 500, playbackRate: 2 }] } });
  assert.equal(splitVisualScene(input, 'video', 1000, 'right').tracks.visual[1].trimStartMs, 2500); assert.equal(splitVisualScene(input, 'video', 20, 'right').tracks.visual.length, 1); assert.equal(splitVisualScene(input, 'video', 1000, 'video').tracks.visual.length, 1);
});
test('virtual title cards project the same times for stage, editor, captions, camera and source cuts', () => {
  const input = project(); input.director.intro = { enabled: true, durationMs: 1000 }; input.director.outro = { enabled: true, durationMs: 500 };
  const projected = renderProjectWithCards(input); assert.equal(projected.tracks.audio.voiceovers[0].startMs, 3200); assert.equal(projected.tracks.captions[0].startMs, 3200); assert.equal(projected.tracks.camera[0].startMs, 3000); assert.equal(projected.director.timelineCuts[0].startMs, 3500);
  assert.equal(buildTimeline(projected).totalMs, buildTimeline(input).totalMs + 1500); assert.equal(input.tracks.audio.voiceovers[0].startMs, 2200);
});
