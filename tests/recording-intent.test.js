import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, MAX_STEPS } from '../packages/core/model.js';
import { advanceProject, projectSaveBase } from '../packages/core/project-versions.js';
import { recordingIntent, validateRecordingIntent } from '../packages/core/recording-intent.js';

const project = () => advanceProject(createSession({ id: 'recording_project', steps: [{ id: 'existing_step', label: 'Keep this caption' }] }));

test('continuation validates the exact persisted version without altering original content', () => {
  const session = project();
  const original = structuredClone(session);
  const intent = recordingIntent({ resumeProjectId: session.id, resumeBase: projectSaveBase(session) });
  assert.equal(intent.kind, 'continue');
  validateRecordingIntent(intent, session);
  assert.deepEqual(session, original);
  assert.throws(() => validateRecordingIntent(intent, { ...session, updatedAt: session.updatedAt + 1 }), /changed/);
  assert.throws(() => validateRecordingIntent(intent, { ...session, revisionId: 'new_revision' }), /changed/);
  assert.throws(() => recordingIntent({ resumeProjectId: session.id }), /Invalid/);
});

test('continuation rejects capacity, pending review and archived projects before capture', () => {
  const session = project();
  const intent = recordingIntent({ resumeProjectId: session.id, resumeBase: projectSaveBase(session) });
  assert.throws(() => validateRecordingIntent(intent, { ...session, steps: Array.from({ length: MAX_STEPS }, () => session.steps[0]) }), /up to 40/);
  assert.throws(() => validateRecordingIntent(intent, { ...session, steps: [{ ...session.steps[0], ocrStatus: 'pending' }] }), /review/);
  assert.throws(() => validateRecordingIntent(intent, { ...session, archivedAt: Date.now() }), /changed/);
  assert.throws(() => validateRecordingIntent(intent, { ...session, historyOf: session.id }), /changed/);
});

test('retake records a selected existing step with a guarded target', () => {
  const session = project();
  const retakeTarget = { sessionId: session.id, stepId: session.steps[0].id, base: projectSaveBase(session) };
  const intent = recordingIntent({ retakeTarget, title: 'Retake' });
  assert.equal(intent.kind, 'retake');
  validateRecordingIntent(intent, session);
  assert.throws(() => validateRecordingIntent(intent, { ...session, steps: [] }), /missing/);
  assert.throws(() => recordingIntent({ resumeProjectId: session.id, retakeTarget }), /Choose/);
  assert.throws(() => recordingIntent({ retakeTarget: { ...retakeTarget, stepId: '../bad' } }), /Invalid/);
  assert.deepEqual(recordingIntent(), { kind: 'new' });
});
