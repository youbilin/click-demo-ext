import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../packages/core/model.js';
import { archiveProject, createProjectBackup, filterProjects } from '../packages/core/project-library.js';
import { advanceProject, projectSaveBase } from '../packages/core/project-versions.js';
import { commitProject, cleanupUnusedFrames, loadSession, loadSessionFrames, resetMemoryBackend } from '../packages/core/storage.js';

test('project search handles multiple terms, archive tabs and legacy rows', () => {
  const rows = [{ id: 'one', title: 'Product demo', siteUrl: 'https://example.com', updatedAt: 4 },
    { id: 'two', title: 'Product tutorial', siteUrl: 'https://example.com', updatedAt: 8, archivedAt: 20 },
    { id: 'three', title: 'Product tutorial', siteUrl: 'https://example.com', updatedAt: 5 },
    { id: 'history', title: 'Product tutorial', updatedAt: 9, historyOf: 'one' }];
  assert.deepEqual(filterProjects(rows, { query: 'PRODUCT example' }).map((row) => row.id), ['three', 'one']);
  assert.deepEqual(filterProjects(rows, { query: 'tutorial', view: 'archived' }).map((row) => row.id), ['two']);
  assert.equal(filterProjects(rows, { query: 'missing' }).length, 0);
  for (const value of [null, -1, Infinity, 'bad']) assert.equal(createSession({ archivedAt: value }).archivedAt, null);
});

test('archive is reversible, guarded, and preserves screenshot references through cleanup', async () => {
  resetMemoryBackend();
  const initial = advanceProject(createSession({ id: 'archive_project', steps: [{ id: 'keep_step', label: 'Keep', durationMs: 2200, captureStatus: 'ready' }] }));
  const saved = await commitProject({ entries: [{ session: initial, frames: { keep_step: 'data:image/png;base64,aGVsbG8=' } }] });
  const archived = await commitProject({ guard: { id: saved.id, base: { ...projectSaveBase(saved), exact: true } }, entries: [{ session: archiveProject(saved, true, saved.updatedAt + 1) }] });
  assert.ok(archived.archivedAt);
  assert.deepEqual(archived.steps, saved.steps);
  await cleanupUnusedFrames();
  assert.equal((await loadSessionFrames(saved.id)).size, 1);
  await assert.rejects(commitProject({ guard: { id: saved.id, base: projectSaveBase(saved) }, entries: [{ session: saved }] }), /changed/);
  const restored = await commitProject({ guard: { id: saved.id, base: projectSaveBase(archived) }, entries: [{ session: archiveProject(archived, false) }] });
  assert.equal((await loadSession(restored.id)).archivedAt, null);
  assert.deepEqual(restored.steps, saved.steps);
  assert.throws(() => archiveProject({ ...saved, recordingState: 'recording' }, true), /Finish/);
});

test('project backups bake privacy regions and sanitize both media metadata and filenames', async () => {
  const original = advanceProject(createSession({ title: 'alice@example.com tutorial', siteUrl: 'https://user:pass@example.com/path?token=private', archivedAt: 100,
    steps: [{ id: 'frame', regions: [{ x: .1, y: .1, w: .3, h: .2, mode: 'solid' }], label: 'alice@example.com' }] }));
  const frame = 'data:image/png;base64,aGVsbG8=';
  await assert.rejects(createProjectBackup(original, { frame }), /renderer/);
  let redacted = 0;
  const backup = await createProjectBackup(original, { frame }, { index: 1, renderFrame: async (_url, regions) => {
    redacted += regions.length;
    return { dataUrl: 'data:image/png;base64,c2FmZQ==' };
  } });
  assert.equal(redacted, 1);
  assert.ok(!backup.name.includes('@'));
  assert.ok(!backup.data.includes('alice@example.com') && !backup.data.includes('token=private'));
  const bundle = JSON.parse(backup.data);
  assert.equal(bundle.frames.frame, 'data:image/png;base64,c2FmZQ==');
  assert.equal(bundle.session.steps[0].regions[0].baked, true);
  assert.equal(bundle.session.archivedAt, 100);
  assert.equal(bundle.session.revisionId, original.revisionId);
  assert.equal(original.steps[0].regions[0].baked, false);
});
