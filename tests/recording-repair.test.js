import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../packages/core/model.js';
import { frameIssues, replaceStepCapture } from '../packages/core/recording-repair.js';
import { advanceProject, copyProjectFrames, projectSaveBase } from '../packages/core/project-versions.js';
import { commitProject, loadSessionFrames, resetMemoryBackend } from '../packages/core/storage.js';
import { prepareExportFrames } from '../packages/core/export-safety.js';

const image = 'data:image/png;base64,aGVsbG8=';
const otherImage = 'data:image/png;base64,d29ybGQ=';

test('missing-frame repair clears export blockers and retains editorial content', async () => {
  const session = createSession({ steps: [{
    id: 'original_step', originId: 'original_lineage', captureStatus: 'missing', captureError: 'Unavailable',
    label: 'Keep caption', note: 'Keep note', durationMs: 2400, holdMs: 5100,
    annotations: [{ type: 'text', label: 'Keep annotation' }],
    audio: { dataUrl: 'data:audio/wav;base64,AAAA', durationMs: 2000 },
    nx: 0.25, ny: 0.5, nRect: { x: 0.2, y: 0.4, w: 0.2, h: 0.1 },
  }] });
  assert.equal(frameIssues(session, {}).length, 1);
  await assert.rejects(prepareExportFrames(session, {}), /Screenshot missing/);
  const step = replaceStepCapture(session.steps[0], { width: 800, height: 600 });
  assert.equal(step.captureStatus, 'ready');
  assert.equal(step.captureError, '');
  for (const field of ['id', 'originId', 'label', 'note', 'durationMs', 'holdMs', 'annotations', 'audio']) {
    assert.deepEqual(step[field], session.steps[0][field]);
  }
  assert.equal(step.x, 200);
  assert.equal(step.y, 300);
  assert.equal(step.rect.left, 160);
  const repaired = { ...session, steps: [step] };
  assert.equal(frameIssues(repaired, { [step.id]: image }).length, 0);
  assert.equal((await prepareExportFrames(repaired, { [step.id]: image })).frames[step.id], image);
});

test('retake adopts new capture geometry and reapplies existing privacy regions', () => {
  const original = createSession({ steps: [{ id: 'original', label: 'My text', durationMs: 1300,
    regions: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1, baked: true, source: 'manual' }] }] }).steps[0];
  const source = createSession({ steps: [{ source: 'desktop', nx: 0.8, ny: 0.7, ocrStatus: 'done',
    regions: [{ x: 0.6, y: 0.1, w: 0.1, h: 0.1, baked: true }] }] }).steps[0];
  const retake = replaceStepCapture(original, { width: 900, height: 600, sourceStep: source });
  assert.equal(retake.id, 'original');
  assert.equal(retake.label, 'My text');
  assert.equal(retake.durationMs, 1300);
  assert.equal(retake.nx, 0.8);
  assert.equal(retake.source, 'desktop');
  assert.equal(retake.regions[0].baked, false);
  assert.equal(retake.regions[1].baked, true);
  assert.throws(() => replaceStepCapture(original, { width: 900, height: 600, sourceStep: { ...source, ocrStatus: 'pending' } }), /Wait/);
});

test('atomic image replacement uses metadata references and keeps checkpoint pixels independent', async () => {
  resetMemoryBackend();
  const initial = advanceProject(createSession({ id: 'repair_project', steps: [{ id: 'step_keep', label: 'Original' }] }));
  const saved = await commitProject({ entries: [{ session: initial, frames: { step_keep: image } }] });
  const checkpoint = copyProjectFrames({ ...saved, historyOf: saved.id }, { step_keep: image });
  const next = advanceProject({ ...saved, steps: [replaceStepCapture(saved.steps[0], { width: 800, height: 600 })] }, saved);
  const replaced = await commitProject({ guard: { id: saved.id, base: projectSaveBase(saved) }, entries: [checkpoint, { session: next, frames: { step_keep: otherImage } }] });
  assert.notEqual(replaced.steps[0].frameId, saved.steps[0].frameId);
  assert.equal((await loadSessionFrames(saved.id)).get('step_keep').dataUrl, otherImage);
  assert.equal((await loadSessionFrames(checkpoint.session.id)).values().next().value.dataUrl, image);
  await assert.rejects(commitProject({ guard: { id: saved.id, base: projectSaveBase(saved) }, entries: [{ session: next, frames: { step_keep: image } }] }), /changed/);
  assert.equal((await loadSessionFrames(saved.id)).get('step_keep').dataUrl, otherImage);
  const missing = copyProjectFrames({ ...saved, historyOf: saved.id }, {}, undefined, { allowMissing: true });
  assert.equal(missing.session.steps[0].captureStatus, 'missing');
});
