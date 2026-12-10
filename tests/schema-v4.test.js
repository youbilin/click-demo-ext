import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, createSession, createStep, migrateSessionV3ToV4, updateStep, moveStepTo, normalizeInputPayload, safeAssetSource } from '../packages/core/model.js';
import { buildTimeline, planCameraTrack, sampleCameraTrack, sampleTimelineState } from '../packages/core/motion-engine.js';
import { exportSessionJson, exportInteractiveHtml } from '../packages/core/html-exporter.js';
import { sanitizeImportedSession, parseImportedBundle } from '../packages/core/storage.js';
import { ensureWorkspace, writeProject, readProject, createCheckpoint, restoreCheckpoint, resolveProjectAsset, writeAsset } from '../packages/engine/workspace.mjs';

test('v3 migration preserves identity, capture metadata, title cards and voiceover associations', () => {
  const legacy = { id: 'legacy', schema: 3, createdAt: 1000, updatedAt: 2000, director: { intro: { enabled: true, title: 'Intro' } }, steps: [{
    id: 'old_step', nx: 0.2, ny: 0.4, nRect: { x: 0.15, y: 0.35, w: 0.1, h: 0.1 },
    annotations: [{ type: 'badge', number: 2, x: 0.2, y: 0.4 }],
    desktop: { appName: 'Editor', controlName: 'Save' }, keystroke: { keys: ['Ctrl', 'S'] },
    audio: { dataUrl: 'data:audio/wav;base64,UklGRg==', durationMs: 2600 },
  }] };
  const before = structuredClone(legacy);
  const project = migrateSessionV3ToV4(legacy);
  assert.deepEqual(legacy, before);
  assert.equal(project.schemaVersion, 4);
  assert.equal(project.id, legacy.id);
  assert.equal(project.createdAt, 1000);
  const scene = project.tracks.visual[0];
  assert.equal(scene.type, 'capture-step');
  assert.equal(scene.id, 'old_step');
  assert.equal(scene.target.nx, 0.2);
  assert.equal(scene.desktop.appName, 'Editor');
  assert.equal(scene.keystroke.display, 'Ctrl + S');
  assert.equal(scene.annotations[0].number, 2);
  assert.equal(project.director.intro.title, 'Intro');
  assert.equal(project.tracks.audio.voiceovers[0].sceneId, scene.id);
  assert.equal(createSession(project).tracks.audio.voiceovers.length, 1);
});

test('legacy mutations keep v4 capture slots current while preserving code, captions and audio', () => {
  const session = createSession({ steps: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }], tracks: {
    visual: [{ id: 'intro', type: 'code-scene', entry: 'scenes/intro/index.html', durationMs: 3000 },
      { id: 'one', type: 'capture-step' }, { id: 'two', type: 'capture-step' }],
    captions: [{ id: 'caption', text: 'Keep me' }], audio: { bgm: [{ id: 'music', src: 'audio/bgm/music.mp3' }] },
  } });
  const edited = updateStep(session, 'one', { label: 'Updated' }).session;
  assert.equal(edited.tracks.visual[1].target.label, 'Updated');
  const moved = moveStepTo(edited, 0, 1).session;
  assert.deepEqual(moved.tracks.visual.map((scene) => scene.id), ['intro', 'two', 'one']);
  assert.equal(moved.tracks.visual[0].entry, 'scenes/intro/index.html');
  assert.equal(moved.tracks.captions[0].text, 'Keep me');
  assert.equal(moved.tracks.audio.bgm[0].id, 'music');
  assert.equal(moved.tracks.visual[1].startMs, 3000);
});

test('code-only and mixed projects import and resolve contiguous visual time', () => {
  const project = createProject({ projectId: 'script_first', tracks: { visual: [
    { id: 'hero', type: 'code-scene', entry: 'scenes/hero/index.html', durationMs: 2800 },
    { id: 'clip', type: 'video-clip', src: 'clips/demo.mp4', durationMs: 1500 },
  ] } });
  assert.deepEqual(project.steps, []);
  const timeline = buildTimeline(project);
  assert.deepEqual(timeline.scenes.map((scene) => [scene.type, scene.startMs, scene.endMs]), [
    ['code-scene', 0, 2800], ['video-clip', 2800, 4300],
  ]);
  assert.equal(parseImportedBundle(project).session.tracks.visual.length, 2);
  assert.throws(() => sanitizeImportedSession({ schemaVersion: 5 }), /Unsupported/);
});

function formSteps() {
  return Array.from({ length: 5 }, (_, i) => createStep({
    id: `field_${i}`, nx: 0.5, ny: 0.4 + i * 0.02, scale: 1.65,
    pageUrl: 'https://example.test/form', nRect: { x: 0.47, y: 0.38 + i * 0.02, w: 0.06, h: 0.035 },
    durationMs: 900, holdMs: 1400,
  }));
}

test('five nearby form actions form one stable camera block with continuous boundaries', () => {
  const timeline = buildTimeline(createSession({ steps: formSteps() }));
  assert.equal(timeline.cameraTrack.length, 1);
  const focused = sampleTimelineState(timeline, 1200).camera;
  for (const scene of timeline.scenes.slice(1)) {
    assert.deepEqual(sampleTimelineState(timeline, scene.startMs).camera, focused);
    assert.deepEqual(sampleTimelineState(timeline, scene.startMs + 1000).camera, focused);
  }
  const frozen = structuredClone(timeline.scenes);
  planCameraTrack(timeline.scenes);
  assert.deepEqual(timeline.scenes, frozen);
});

test('nearby pans retain scale; page changes pull out; manual camera ranges win', () => {
  const steps = formSteps().slice(0, 3);
  steps[1].nx = 0.76; steps[1].nRect = null;
  steps[2].pageUrl = 'https://example.test/result';
  const timeline = buildTimeline(createSession({ steps }));
  assert.equal(sampleCameraTrack(timeline.cameraTrack, timeline.scenes[1].startMs + 1000).scale, 1.65);
  assert.ok(sampleCameraTrack(timeline.cameraTrack, timeline.scenes[2].startMs - 1).scale < 1.01);
  const manual = { id: 'manual', source: 'manual', startMs: 100, endMs: 1300, keyframes: [{ timeMs: 100, fx: 0.7, fy: 0.3, scale: 2 }] };
  const track = planCameraTrack(timeline.scenes, {}, [manual]);
  assert.equal(sampleCameraTrack(track, 900).scale, 2);
  assert.equal(sampleCameraTrack(track, 1400).scale, 1.65);
  const classic = buildTimeline(createSession({ steps: formSteps(), director: { cameraPolicy: { mode: 'classic' } } }));
  assert.ok(sampleCameraTrack(classic.cameraTrack, classic.scenes[1].startMs - 1).scale < 1.01);
});

test('input normalization removes sensitive imports and exported JSON removes secret references', () => {
  const payload = normalizeInputPayload({ typedText: 'person@example.test', computedStyle: { color: 'url(unsafe)', fontSizePx: 999 } });
  assert.equal(payload.masked, true);
  assert.ok(!JSON.stringify(payload).includes('person@example'));
  assert.equal(payload.computedStyle.color, '#0f172a');
  const project = createSession({ director: { secretRef: 'private-vault-id' }, steps: [{ id: 'input', kind: 'input', input: payload }] });
  const json = exportSessionJson(project);
  assert.ok(!json.includes('secretRef'));
  assert.ok(!json.includes('private-vault-id'));
  const html = exportInteractiveHtml(project);
  assert.ok(html.includes('cameraTrack'));
  assert.ok(html.includes('function cameraAt'));
});

test('workspace writes are atomic, conflict checked, reversible and preserve immutable assets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-v4-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureWorkspace(root);
  const asset = writeAsset(root, 'frames', Buffer.from('original bytes'), 'webp', 'step_one');
  let project = writeProject(root, createProject({ projectId: 'workspace', title: 'Original' }));
  const checkpoint = createCheckpoint(root, 'Before edit');
  project = writeProject(root, { ...project, title: 'Edited' }, { updatedBy: 'mcp:codex' });
  assert.equal(project.revision, 2);
  assert.equal(readProject(root).project.title, 'Edited');
  assert.throws(() => writeProject(root, { ...project, revision: 1 }), /changed on disk/);
  assert.equal(readProject(root).project.revision, 2);
  project = restoreCheckpoint(root, checkpoint.id);
  assert.equal(project.title, 'Original');
  assert.equal(project.revision, 3);
  assert.equal(readFileSync(resolveProjectAsset(root, asset), 'utf8'), 'original bytes');
  assert.ok(!existsSync(join(root, 'project.lock')));
  writeFileSync(join(root, 'project.lock'), JSON.stringify({ pid: process.pid, createdAt: Date.now() }));
  assert.throws(() => writeProject(root, project), /another process/);
  for (const path of ['../outside', '/outside', 'C:\\outside', 'https://example.test/file']) {
    assert.equal(safeAssetSource(path), null);
    assert.throws(() => resolveProjectAsset(root, path));
  }
});
