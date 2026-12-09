import { advanceProject } from './project-versions.js';
import { prepareExportFrames } from './export-safety.js';
import { exportSessionJson } from './html-exporter.js';

export const MAX_BACKUP_BYTES = 128 * 1024 * 1024;

export function filterProjects(rows, { query = '', view = 'active' } = {}) {
  const terms = String(query).trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => !row.historyOf && Boolean(row.archivedAt) === (view === 'archived')
    && terms.every((term) => [row.title, row.description, row.siteUrl].join(' ').toLocaleLowerCase().includes(term)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function archiveProject(session, archived, now = Date.now()) {
  if (session.historyOf || ['recording', 'paused'].includes(session.recordingState)
    || session.steps.some((step) => step.ocrStatus === 'pending')) throw new Error('Finish recording and screenshot review before archiving.');
  const updatedAt = Math.max(now, session.updatedAt + 1);
  return advanceProject({ ...session, archivedAt: archived ? updatedAt : null, updatedAt }, session);
}

/** All backup media goes through the same pixel and metadata safety pass as exports. */
export async function createProjectBackup(session, sourceFrames, options = {}) {
  const safe = await prepareExportFrames(session, sourceFrames, options);
  const slug = safe.session.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'project';
  const prefix = String((options.index || 0) + 1).padStart(2, '0');
  const name = `${prefix}-${slug}.clickdemo.json`;
  const data = exportSessionJson(safe.session, { frames: safe.frames, projectHistory: true });
  const bytes = new TextEncoder().encode(data).byteLength;
  if (bytes > MAX_BACKUP_BYTES) throw new Error('This project exceeds the 128 MiB backup limit. Back up a smaller project.');
  return { name, data, bytes, summary: { file: name, title: safe.session.title, projectId: session.projectId,
    revisionId: session.revisionId, archivedAt: session.archivedAt || null, steps: session.steps.length } };
}
