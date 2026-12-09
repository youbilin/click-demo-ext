import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, WORKFLOW_PRESET_IDS } from '../packages/core/model.js';
import { applyWorkflowPreset, getWorkflowPreset, workflowSettings } from '../packages/core/workflow-presets.js';
import { commitProject, loadSession, resetMemoryBackend } from '../packages/core/storage.js';

test('workflow presets retain editorial content and explicit timing', () => {
  const session = createSession({
    title: 'My workflow',
    director: { backdrop: { windowTitle: 'My app' }, intro: { enabled: true, title: 'Introduction' } },
    steps: [{
      id: 'step_original', label: 'Keep this', note: 'Keep my note', durationMs: 2100, holdMs: 5200,
      annotations: [{ type: 'text', label: 'My annotation' }],
      audio: { dataUrl: 'data:audio/webm;base64,AAAA', durationMs: 1600 },
      regions: [{ x: 0.1, y: 0.2, w: 0.1, h: 0.1, source: 'manual' }],
    }],
  });
  const before = structuredClone(session);
  for (const id of WORKFLOW_PRESET_IDS) {
    const result = applyWorkflowPreset(session, id);
    assert.equal(result.workflowPreset, id);
    assert.deepEqual(result.steps, before.steps);
    assert.equal(result.title, before.title);
    assert.equal(result.director.backdrop.windowTitle, 'My app');
    assert.equal(result.director.intro.title, 'Introduction');
  }
  assert.deepEqual(session, before);
});

test('workflow preferences use fresh normalized styles and safe fallback', () => {
  assert.equal(getWorkflowPreset('invalid').id, 'product');
  assert.equal(getWorkflowPreset('tutorial').guided, true);
  assert.equal(getWorkflowPreset('article').crop, 'focus');
  const settings = workflowSettings('article');
  assert.equal(settings.workflowStyle.stageStyle, 'bleed');
  settings.workflowStyle.director.backdrop.padding = 99;
  assert.equal(workflowSettings('article').workflowStyle.director.backdrop.padding, 0);
  assert.equal(createSession({ workflowPreset: 'invalid' }).workflowPreset, null);
});

test('workflow metadata survives guarded project saves', async () => {
  resetMemoryBackend();
  const original = createSession(applyWorkflowPreset({ id: 'session_workflow' }, 'tutorial'));
  const saved = await commitProject({ entries: [{ session: original }] });
  assert.equal(saved.workflowPreset, 'tutorial');
  assert.equal((await loadSession(saved.id)).workflowPreset, 'tutorial');
});
