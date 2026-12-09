import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, createSession } from '../packages/core/model.js';
import { cleanupUnusedFrames, createMemoryBackend, loadSession, loadSessionFrames, saveFrame, saveSession, setCustomBackend } from '../packages/core/storage.js';
import { commitRecordingChange, recoverInterruptedRecordings, retryStorageWrite } from '../packages/core/recording-storage.js';

const image = 'data:image/png;base64,aGVsbG8=';

test('capture transaction commits metadata and image together and rejects a stale recorder', async () => {
  const backend = createMemoryBackend();
  setCustomBackend(backend);
  try {
    const base = await saveSession(createSession({ recordingState: 'recording' }));
    const { session: next } = addStep(base, { id: 'capture_1', captureStatus: 'ready' });
    const saved = await commitRecordingChange(base, next, { capture_1: image });
    assert.equal((await loadSession(base.id)).steps[0].frameId, saved.steps[0].frameId);
    assert.equal((await loadSessionFrames(base.id)).get('capture_1').dataUrl, image);
    assert.equal(base.steps.length, 0);
    assert.ok(saved.updatedAt > base.updatedAt);
    await assert.rejects(commitRecordingChange(base, next, { capture_1: image }), /changed/);
    assert.equal((await backend.size()).frames, 1);
  } finally { setCustomBackend(null); }
});

test('transient storage failure retries the entire capture and leaves no partial frame', async () => {
  const backend = createMemoryBackend();
  const commit = backend.commitProject.bind(backend);
  let attempts = 0;
  backend.commitProject = async (...args) => {
    attempts++;
    if (attempts === 1) throw new Error('Disk temporarily unavailable');
    return commit(...args);
  };
  setCustomBackend(backend);
  try {
    const base = await saveSession(createSession());
    const { session: next } = addStep(base, { id: 'capture_retry' });
    await retryStorageWrite(() => commitRecordingChange(base, next, { capture_retry: image }));
    assert.equal(attempts, 2);
    assert.equal((await loadSession(base.id)).steps.length, 1);
    assert.equal((await backend.size()).frames, 1);
    let conflicts = 0;
    await assert.rejects(retryStorageWrite(() => { conflicts++; throw new Error('The project changed'); }), /changed/);
    assert.equal(conflicts, 1);
  } finally { setCustomBackend(null); }
});

test('restart recovery marks interrupted projects without changing completed recordings', async () => {
  setCustomBackend(createMemoryBackend());
  try {
    const interrupted = await saveSession(createSession({ recordingState: 'recording', steps: [{ label: 'Saved click' }] }));
    const complete = await saveSession(createSession({ recordingState: 'complete' }));
    assert.deepEqual(await recoverInterruptedRecordings(), [interrupted.id]);
    assert.equal((await loadSession(interrupted.id)).recordingState, 'interrupted');
    assert.equal((await loadSession(interrupted.id)).steps[0].label, 'Saved click');
    assert.equal((await loadSession(complete.id)).recordingState, 'complete');
    assert.deepEqual(await recoverInterruptedRecordings(), []);
  } finally { setCustomBackend(null); }
});

test('cleanup removes only orphan frames and preserves frames referenced by version history', async () => {
  setCustomBackend(createMemoryBackend());
  try {
    const frameId = await saveFrame({ sessionId: 'history', stepId: 'saved', dataUrl: image });
    await saveSession(createSession({ id: 'history', historyOf: 'active', steps: [{ id: 'saved', frameId }] }));
    await saveFrame({ sessionId: 'active', stepId: 'failed', dataUrl: image });
    assert.deepEqual(await cleanupUnusedFrames(), { removed: 1, bytes: 5 });
    assert.equal((await loadSessionFrames('history')).size, 1);
    assert.deepEqual(await cleanupUnusedFrames(), { removed: 0, bytes: 0 });
  } finally { setCustomBackend(null); }
});
