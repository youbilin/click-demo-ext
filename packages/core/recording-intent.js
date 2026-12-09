import { MAX_STEPS, normalizeRetakeTarget, projectKey } from './model.js';
import { matchesProjectBase } from './project-versions.js';

export function recordingIntent(options = {}) {
  if (options.resumeProjectId && options.retakeTarget) throw new Error('Choose a continuation or a retake.');
  if (options.resumeProjectId) {
    const sessionId = projectKey(options.resumeProjectId);
    if (!sessionId || !options.resumeBase || !Number.isFinite(Number(options.resumeBase.updatedAt))) throw new Error('Invalid continuation project.');
    return { kind: 'continue', sessionId, base: { revisionId: projectKey(options.resumeBase.revisionId), updatedAt: Number(options.resumeBase.updatedAt) } };
  }
  if (options.retakeTarget) {
    const target = normalizeRetakeTarget(options.retakeTarget);
    if (!target) throw new Error('Invalid retake target.');
    return { kind: 'retake', ...target, title: String(options.title || '').trim().slice(0, 120) };
  }
  return { kind: 'new' };
}

export function validateRecordingIntent(intent, session) {
  if (intent.kind === 'new') return;
  if (!session || session.id !== intent.sessionId || session.historyOf || session.archivedAt
    || !matchesProjectBase(session, { ...intent.base, exact: true })) {
    throw new Error('The local project changed. Reopen it and try again.');
  }
  if (session.steps.some((step) => step.ocrStatus === 'pending')) throw new Error('Wait for screenshot review to finish.');
  if (intent.kind === 'continue' && session.steps.length >= MAX_STEPS) throw new Error(`A project can contain up to ${MAX_STEPS} steps.`);
  if (intent.kind === 'retake' && !session.steps.some((step) => step.id === intent.stepId)) throw new Error('The retake step is missing.');
}
