import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTimelineAudio, renderMp4 } from '../packages/core/mp4-muxer.js';

const timeline = { totalMs: 1000, scenes: [{ id: 'a', kind: 'click', startMs: 0, endMs: 1000, durationMs: 600, audio: { dataUrl: 'data:audio/wav;base64,aA==' } }] };
const supported = { AudioEncoder: { isConfigSupported: async () => ({ supported: true }) }, AudioData: class {} };

test('requested audio is preflighted, and explicitly silent exports need no audio APIs', async () => {
  assert.equal(await prepareTimelineAudio(timeline, { includeAudio: false }, {}), null);
  await assert.rejects(prepareTimelineAudio(timeline, {}, {}), { code: 'audioUnsupported' });
  await assert.rejects(prepareTimelineAudio(timeline, {}, { ...supported, AudioEncoder: { isConfigSupported: async () => ({ supported: false }) } }), { code: 'audioUnsupported' });
  assert.equal(await prepareTimelineAudio({ scenes: [{ kind: 'result' }] }, {}, {}), null);
  const original = globalThis.VideoEncoder;
  let created = 0;
  globalThis.VideoEncoder = class { constructor() { created++; } };
  try {
    await assert.rejects(renderMp4(timeline), { code: 'audioUnsupported' });
    assert.equal(created, 0, 'audio preflight must finish before video encoding starts');
  } finally { if (original) globalThis.VideoEncoder = original; else delete globalThis.VideoEncoder; }
});

test('an unreadable voiceover rejects the complete export and closes its decoder', async () => {
  let closed = false;
  const environment = { ...supported,
    fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }),
    AudioContext: class { async decodeAudioData() { throw new Error('Invalid clip'); } async close() { closed = true; } },
  };
  await assert.rejects(prepareTimelineAudio(timeline, {}, environment), { code: 'audioClipFailed' });
  assert.equal(closed, true);
  environment.AudioContext = class {
    async decodeAudioData() { return { length: 4800, sampleRate: 48000, numberOfChannels: 2, getChannelData: () => new Float32Array(4800).fill(0.1) }; }
    async close() {}
  };
  const prepared = await prepareTimelineAudio(timeline, {}, environment);
  assert.equal(prepared.hasSignal, true);
  assert.equal(prepared.pcm.length, 48000);
  assert.equal(prepared.config.codec, 'mp4a.40.2');
});
