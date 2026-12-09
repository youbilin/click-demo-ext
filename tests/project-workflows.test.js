import assert from 'node:assert/strict';
import test from 'node:test';
import { createSession, MAX_STEPS } from '../packages/core/model.js';
import {
  advanceProject, appendProjectSteps, compareProjectVersions, copyProjectFrames, projectChanges, projectSaveBase,
} from '../packages/core/project-versions.js';
import {
  commitProject, deleteSession, listProjectVersions, listSessions, loadSession,
  loadSessionFrames, parseImportedBundle, resetMemoryBackend,
} from '../packages/core/storage.js';
import { exportInteractiveHtml, exportSessionJson } from '../packages/core/html-exporter.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { applyExportPreset, makeExportPreset, normalizeExportPresets } from '../packages/core/export-presets.js';
import { zipParts } from '../packages/core/zip.js';

const image = 'data:image/png;base64,aGVsbG8=';

test('portable revisions distinguish updates, older files, repeats and divergent edits', () => {
  const seed = advanceProject(createSession({ steps: [{ label: 'Open', pageUrl: 'https://test.invalid' }, { label: 'Save' }] }));
  const edited = advanceProject(createSession({ ...seed, steps: [{ ...seed.steps[0], note: 'A subtitle' }, seed.steps[1]] }), seed);
  const reordered = advanceProject(createSession({ ...seed, steps: [...seed.steps].reverse() }), seed);
  const frames = Object.fromEntries(edited.steps.map((step) => [step.id, image]));
  const portable = JSON.parse(exportSessionJson(edited, { frames, projectHistory: true }));
  const received = parseImportedBundle(portable);
  assert.notEqual(received.session.id, edited.id);
  assert.notEqual(received.session.steps[0].id, edited.steps[0].id);
  assert.equal(received.session.steps[0].originId, edited.steps[0].originId);
  assert.equal(compareProjectVersions(received.session, seed), 'update');
  assert.equal(compareProjectVersions(seed, received.session), 'older');
  assert.equal(compareProjectVersions(received.session, edited), 'duplicate');
  assert.equal(compareProjectVersions(received.session, reordered), 'conflict');
  assert.deepEqual(projectChanges(received.session, reordered), { added: 0, removed: 0, edited: 1, reordered: true, settings: false });

  const legacy = parseImportedBundle(JSON.parse(exportSessionJson(edited, { frames })));
  assert.equal(compareProjectVersions(legacy.session, seed), 'unrelated');
  assert.equal(Object.keys(legacy.frames).length, 2);
  assert.throws(() => parseImportedBundle({ ...portable, session: { ...portable.session, revisionId: '../file' } }), /version metadata/);
});

test('project transaction keeps independent history images and rejects stale or partial writes', async () => {
  resetMemoryBackend();
  const active = advanceProject(createSession({ title: 'Project', steps: [{ label: 'Original' }] }));
  const frames = { [active.steps[0].id]: image };
  const saved = await commitProject({ entries: [{ session: active, frames }] });
  const checkpoint = copyProjectFrames({ ...saved, historyOf: active.id }, frames);
  const guard = { id: active.id, base: projectSaveBase(saved) };
  const next = advanceProject({ ...saved, steps: [] });
  await assert.rejects(commitProject({ guard, entries: [checkpoint, {
    session: { ...next, steps: [{ id: 'broken' }] }, frames: { broken: 'data:text/plain,invalid' },
  }] }), /Invalid project image/);
  assert.deepEqual(await listProjectVersions(active.id), []);

  await commitProject({ guard, entries: [checkpoint, { session: next, replaceFrames: true }] });
  assert.equal((await listSessions()).length, 1);
  assert.equal((await listProjectVersions(active.id)).length, 1);
  assert.equal((await loadSessionFrames(active.id)).size, 0);
  assert.equal((await loadSessionFrames(checkpoint.session.id)).values().next().value.dataUrl, image);
  await assert.rejects(commitProject({ guard, entries: [{ session: saved }] }), /local project changed/);
  assert.equal((await loadSession(active.id)).revisionId, next.revisionId);
  await deleteSession(active.id);
  assert.equal(await loadSession(checkpoint.session.id), null);
  assert.equal((await loadSessionFrames(checkpoint.session.id)).size, 0);
});

test('mixed recordings retain original geometry, and serialized playback fits the frame and its hotspot together', () => {
  const browser = createSession({ viewport: { width: 1200, height: 800 }, steps: [{ pageUrl: 'https://test.invalid' }] });
  const desktop = createSession({ steps: [{
    desktop: { appName: 'Editor.exe' }, viewport: { width: 400, height: 800 }, nx: 0.8, ny: 0.2,
    nRect: { x: 0.7, y: 0.1, w: 0.2, h: 0.3 },
    annotations: [{ type: 'arrow', x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 }],
  }] });
  const merged = appendProjectSteps(browser, desktop, { [desktop.steps[0].id]: image });
  const step = merged.session.steps[1];
  assert.deepEqual(merged.session.steps.map((row) => row.source), ['browser', 'desktop']);
  assert.deepEqual(step.viewport, desktop.steps[0].viewport);
  assert.notEqual(step.originId, desktop.steps[0].originId);
  assert.equal(merged.frames[step.id], image);
  assert.deepEqual(step.annotations, desktop.steps[0].annotations);
  const scene = buildTimeline(merged.session, { fitViewport: browser.viewport }).scenes[1];
  assert.equal(scene.point.x, 0.6);
  assert.equal(scene.point.y, 0.2);
  assert.ok(Math.abs(scene.annotations[0].x1 - 0.4) < 1e-9);
  assert.ok(Math.abs(scene.nRect.w - 1 / 15) < 1e-9);
  assert.match(exportInteractiveHtml(merged.session, { frames: merged.frames }), /"frameFit":\{"x":0\.333/);
  const full = createSession({ steps: Array.from({ length: MAX_STEPS }, () => ({})) });
  assert.throws(() => appendProjectSteps(full, desktop, {}), /40 steps/);
});

test('brand presets transfer reusable settings and leave each project’s text and timeline intact', () => {
  const preset = makeExportPreset(' Brand ', {
    stageStyle: 'bleed', theme: 'light', quality: 'high', includeAudio: false, formats: ['markdown', 'html', 'invalid'],
    director: {
      backdrop: { windowTitle: 'Source text', preset: 'ocean' },
      caption: { textColor: '#10b981' },
      intro: { enabled: true, title: 'Private title' },
      outro: { enabled: true, title: 'Private CTA' },
    },
  });
  const serialized = JSON.stringify([preset]);
  assert.doesNotMatch(serialized, /Private|Source text/);
  const [loaded] = normalizeExportPresets(JSON.parse(serialized));
  assert.deepEqual(loaded.formats, ['html', 'markdown']);
  assert.equal(loaded.includeAudio, false);
  const applied = applyExportPreset(createSession({
    director: { intro: { enabled: true, title: 'This project' }, backdrop: { windowTitle: 'Destination' } },
  }), loaded);
  assert.equal(applied.director.intro.title, 'This project');
  assert.equal(applied.director.backdrop.windowTitle, 'Destination');
  assert.equal(applied.director.caption.textColor, '#10b981');
  assert.equal(applied.stageStyle, 'bleed');
});

test('ZIP32 stores UTF-8 paths, checksums and central-directory offsets', () => {
  const parts = zipParts([{ name: '教学.md', data: '123456789' }, { name: 'assets/step.webp', data: new Uint8Array([1, 2]) }]);
  const zip = Buffer.concat(parts);
  const end = zip.length - 22;
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  assert.equal(zip.readUInt32LE(directory), 0x02014b50);
  assert.equal(zip.readUInt32LE(14), 0xcbf43926);
  assert.equal(zip.readUInt16LE(6), 0x0800);
  assert.equal(zip.readUInt16LE(8), 0);
  assert.equal(zip.toString('utf8', 30, 30 + zip.readUInt16LE(26)), '教学.md');
  assert.throws(() => zipParts([{ name: '../outside', data: '' }]), /ZIP path/);
});
