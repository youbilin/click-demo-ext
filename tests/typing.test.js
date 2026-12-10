import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession, createStep } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { buildTypingSchedule, renderTypingStep, sampleTypingState } from '../packages/core/typing-renderer.js';
import { commitProject, createMemoryBackend, loadSessionFrames, parseImportedBundle, setCustomBackend, cleanupUnusedFrames } from '../packages/core/storage.js';
import { prepareExportFrames } from '../packages/core/export-safety.js';
import { exportInteractiveHtml } from '../packages/core/html-exporter.js';

const image = 'data:image/png;base64,AQID';
const inputStep = (input = {}) => createStep({ id: 'typed', kind: 'input', nRect: { x: 0.1, y: 0.2, w: 0.4, h: 0.1 },
  input: { typedText: '中文 👩‍💻 café!', ...input } });

test('typing uses deterministic graphemes, bounded jitter and a hold long enough to finish', () => {
  const step = inputStep();
  const schedule = buildTypingSchedule(step);
  assert.deepEqual(schedule, buildTypingSchedule(step));
  assert.ok(schedule.chars.includes('👩‍💻'));
  assert.equal(sampleTypingState(step, schedule.startMs - 1, schedule).active, false);
  assert.equal(sampleTypingState(step, schedule.endMs + 160, schedule).text, step.input.typedText);
  const long = createSession({ steps: [inputStep({ typedText: 'a'.repeat(300) })] });
  const scene = buildTimeline(long).scenes[0];
  assert.ok(scene.durationMs + scene.holdMs >= scene.typingSchedule.endMs + 160);
});

test('edited typing remains corrected after the real after-frame fades in', () => {
  const step = inputStep({ typedText: 'corrected', edited: true });
  const operations = [];
  const ctx = { globalAlpha: 1, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
    fillRect() {}, drawImage() { operations.push('after'); }, measureText(text) { return { width: text.length * 8 }; },
    fillText(text) { operations.push(text); } };
  renderTypingStep(ctx, step, 1e6, { afterImage: {} });
  assert.deepEqual(operations, ['after', 'corrected']);
});

test('all input image variants are committed atomically and survive orphan cleanup', async () => {
  const backend = createMemoryBackend(); setCustomBackend(backend);
  try {
    const step = inputStep({ microFrames: [{ timeMs: 20, src: null }] });
    const session = await commitProject({ entries: [{ session: createSession({ steps: [step] }),
      frames: { typed: image, 'typed:after': image, 'typed:micro:0': image } }] });
    assert.equal((await loadSessionFrames(session.id)).size, 3);
    assert.equal((await cleanupUnusedFrames()).removed, 0);
    assert.equal(session.tracks.visual[0].afterFrameId, session.steps[0].afterFrameId);
    const parsed = parseImportedBundle({ session, frames: Object.fromEntries([...await loadSessionFrames(session.id)].map(([key, value]) => [key, value.dataUrl])) });
    assert.equal(Object.keys(parsed.frames).length, 3);
    assert.ok(parsed.frames[`${parsed.session.steps[0].id}:after`]);
  } finally { setCustomBackend(null); }
});

test('imports rekey script, voiceover and caption associations along with capture scenes', () => {
  const session = createSession({ steps: [inputStep()], script: { blocks: [{ id: 'block', sceneId: 'typed', text: 'Narration' }] },
    tracks: { captions: [{ sceneId: 'typed', text: 'Hello' }], audio: { voiceovers: [{ sceneId: 'typed', src: 'audio/voice/test.wav' }] } } });
  const imported = parseImportedBundle({ session, frames: { typed: image, 'typed:after': image } });
  const id = imported.session.steps[0].id;
  assert.notEqual(id, 'typed');
  assert.equal(imported.session.script.blocks[0].sceneId, id);
  assert.equal(imported.session.tracks.audio.voiceovers[0].sceneId, id);
  assert.equal(imported.session.tracks.captions[0].sceneId, id);
});

test('PII imports mask text and protect every before, after and micro image without embedded originals', async () => {
  const step = inputStep({ typedText: 'contact@example.com', microFrames: [{ timeMs: 10, src: image }] });
  assert.equal(step.input.masked, true);
  const roles = [];
  const safe = await prepareExportFrames(createSession({ steps: [{ ...step, frame: { before: image, after: image } }] }),
    { typed: image, 'typed:after': image, 'typed:micro:0': image }, { renderFrame: async (url, regions, { role }) => {
      assert.ok(regions.some((region) => region.label === 'Protected input'));
      roles.push(role); return { dataUrl: 'data:image/png;base64,BAUG' };
    } });
  assert.deepEqual(roles, ['before', 'after', 'micro']);
  assert.ok(!JSON.stringify(safe.session).includes(image));
  assert.ok(!JSON.stringify(safe).includes('contact@example.com'));
  const html = exportInteractiveHtml(safe.session, { frames: safe.frames });
  assert.ok(html.includes('f0:after'));
  assert.ok(html.includes('renderTypingStep'));
  assert.ok(!html.includes('contact@example.com'));
});
