import { commitProject, getBackend, saveSession } from './storage.js';
import { advanceProject, projectSaveBase } from './project-versions.js';

/** The screenshot and its step become visible in the same storage transaction. */
export async function commitRecordingChange(base, next, frames = {}) {
  const session = advanceProject({ ...next, updatedAt: Math.max(Date.now(), (base.updatedAt || 0) + 1) }, base);
  return commitProject({
    guard: { id: base.id, base: { ...projectSaveBase(base), exact: true } },
    entries: [{ session, frames }],
  });
}

/** Retry a transient write once; conflicts and malformed data require user action. */
export async function retryStorageWrite(operation) {
  try { return await operation(); } catch (error) {
    if (/changed|already|invalid|missing|duplicate/i.test(String(error?.message || error))) throw error;
    await new Promise((resolve) => setTimeout(resolve, 120));
    return operation();
  }
}

/** Completed steps survive a browser/app restart; interrupted projects remain editable. */
export async function recoverInterruptedRecordings() {
  const recovered = [];
  for (const session of await getBackend().listSessions()) {
    if (session.historyOf || !['recording', 'paused'].includes(session.recordingState)) continue;
    await saveSession({ ...session, recordingState: 'interrupted' });
    recovered.push(session.id);
  }
  return recovered;
}
