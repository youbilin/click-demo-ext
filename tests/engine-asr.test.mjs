import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createProject } from '../packages/core/model.js';
import { buildTimeline, sampleTimelineState } from '../packages/core/motion-engine.js';
import { cutPcm, outputTimeForSource, sourceTimeForOutput } from '../packages/core/time-edits.js';
import { correctScriptWords, detectRetakes } from '../packages/engine/ai-router/script-correction.mjs';
import { transcribeAudioTrack, requestCompatibleTranscription, transcribeSenseVoice, ensureSenseVoice, SENSEVOICE } from '../packages/engine/ai-router/asr.mjs';
import { writeProject, readProject, writeAsset } from '../packages/engine/workspace.mjs';
import { pcmToWav, decodeAudio, runMediaCommand } from '../packages/engine/render/media.mjs';
import { mixProjectAudio } from '../packages/engine/render/audio-mixer.mjs';
import { openStage, renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
let hasBrowser = false; try { hasBrowser = Boolean(chromiumPath()); } catch {}

const rootFor = (t) => { const root = mkdtempSync(join(tmpdir(), 'clickvideo-asr-')); t.after(() => rmSync(root, { recursive: true, force: true })); return root; };
const words = (text) => text.split(' ').map((word, index) => ({ word, startMs: index * 400, endMs: index * 400 + 350 }));
test('script edit alignment restores split brand spelling and marks repeated phrases without hiding departures', () => {
  const corrected = correctScriptWords('Open ClickVideo in Tauri.', words('Open Click Video in Tari'));
  assert.equal(corrected.words.map((word) => word.word).join(' '), 'Open ClickVideo in Tauri.');
  assert.ok(corrected.corrections.some((row) => row.to === 'ClickVideo'));
  const repeats = detectRetakes(words('Open the workspace Open the workspace Save changes'));
  assert.equal(repeats.length, 1); assert.equal(repeats[0].startMs, 0); assert.equal(repeats[0].endMs, 1200);
  assert.equal(correctScriptWords('Delete all accounts now.', words('We open the dashboard')).reviewRequired, true);
});
test('non-destructive cuts map picture and stereo PCM to the same source time', () => {
  const project = createProject({ tracks: { visual: [{ id: 'a', type: 'code-scene', durationMs: 2000 }, { id: 'b', type: 'code-scene', durationMs: 3000 }] },
    director: { timelineCuts: [{ startMs: 1500, endMs: 1900, reason: 'silence' }] } });
  const timeline = buildTimeline(project); assert.equal(timeline.totalMs, 4600); assert.equal(timeline.sourceTotalMs, 5000);
  const frame = sampleTimelineState(timeline, 1600); assert.equal(frame.scene.id, 'b'); assert.equal(frame.sourceTimeMs, 2000);
  assert.equal(outputTimeForSource(2100, timeline.cuts), 1700); assert.equal(sourceTimeForOutput(1700, timeline.cuts), 2100);
  const pcm = Float32Array.from({ length: 10000 }, (_, index) => index);
  const edited = cutPcm(pcm, 1000, 2, timeline.cuts); assert.equal(edited.length, 9200); assert.equal(edited[3200], pcm[4000]);
});
test('known script VAD and imported subtitles persist aligned captions and reversible silence cuts with real audio', async (t) => {
  const root = rootFor(t), samples = new Float32Array(16000 * 3);
  for (let i = 0; i < samples.length; i++) if (i < 8000 || i > 32000) samples[i] = Math.sin(i / 16000 * 2 * Math.PI * 330) * .2;
  const src = writeAsset(root, 'audio/voice', pcmToWav(samples, 16000), 'wav', 'mic');
  writeProject(root, createProject({ tracks: { visual: [{ id: 'scene', type: 'code-scene', durationMs: 3000 }],
    audio: { voiceovers: [{ id: 'mic', origin: 'recorded', sceneId: 'scene', src, startMs: 0, durationMs: 3000 }] } },
    script: { blocks: [{ id: 'block', sceneId: 'scene', text: 'Open ClickVideo. Save the project.' }] } }));
  const result = await transcribeAudioTrack(root, { trackId: 'mic', removeSilence: true });
  assert.equal(result.provider, 'script-vad'); assert.equal(result.alignment, 'vad-estimated'); assert.ok(result.words.length > 3); assert.equal(result.cuts.length, 1);
  const info = readProject(root); assert.equal(info.project.tracks.captions[0].sceneId, 'scene'); assert.equal(info.project.director.timelineCuts.length, 1);
  const timeline = buildTimeline(info.project), mix = await mixProjectAudio(root);
  assert.equal(mix.durationMs, Math.round(timeline.totalMs)); assert.ok(mix.durationMs < timeline.sourceTotalMs);
  const imported = await transcribeAudioTrack(root, { trackId: 'mic', subtitles: '1\n00:00:00,000 --> 00:00:00,450\nClickVideo\n', scriptAwareCorrection: false });
  assert.equal(imported.provider, 'import'); assert.equal(imported.words[0].word, 'ClickVideo');
  await assert.rejects(transcribeAudioTrack(root, { trackId: 'mic', expectedRevision: 1 }), /changed/);
});
test('compatible ASR sends actual multipart audio, vault credentials, and converts provider word seconds', async (t) => {
  const server = createServer(async (req, res) => { const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const data = Buffer.concat(chunks); assert.match(req.headers['content-type'], /^multipart\/form-data; boundary=/);
    assert.equal(req.headers.authorization, 'Bearer fixture-credential'); assert.ok(data.includes(Buffer.from('RIFF'))); assert.ok(data.includes(Buffer.from('whisper-1')));
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ text: 'Hello world', words: [{ word: 'Hello', start: .1, end: .4 }, { word: 'world', start: .5, end: .9 }] })); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const result = await requestCompatibleTranscription(pcmToWav(new Float32Array(1600), 16000), { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'whisper-1', secretRef: 'test' }, { secretStore: { get: async () => 'fixture-credential' } });
  assert.equal(result.alignment, 'provider'); assert.equal(result.words[1].startMs, 500);
});
test('actual Chromium Stage seeks source frames across cuts and exports the shortened exact 60fps video', { skip: !hasBrowser }, async (t) => {
  const root = rootFor(t), source = '<body style="margin:0;background:#102030;color:white"><script>window.__CLICKVIDEO_SCENE__={init(){},seek(t){document.body.textContent=String(t)},destroy(){}}</script>';
  const entry = writeAsset(root, 'scenes', Buffer.from(source), 'html', 'scene');
  writeProject(root, createProject({ tracks: { visual: [{ id: 'first', type: 'code-scene', entry, durationMs: 600 }, { id: 'second', type: 'code-scene', entry, durationMs: 600 }] },
    director: { timelineCuts: [{ startMs: 200, endMs: 500, reason: 'silence' }] } }));
  const stage = await openStage(root, { width: 320, height: 180 });
  try { assert.equal(stage.durationMs, 900); assert.equal((await stage.seek(400)).sceneId, 'second'); } finally { await stage.close(); }
  const rendered = await renderVideo(root, { width: 320, height: 180, audio: false });
  assert.equal(rendered.frameCount, 54); assert.equal(rendered.fps, 60); assert.ok(rendered.durationMs >= 900 && rendered.durationMs < 940);
});
test('pinned SenseVoice model decodes real upstream Chinese audio on native CPU without Python', { skip: process.env.CLICKVIDEO_TEST_MODELS !== '1' }, async (t) => {
  const files = await ensureSenseVoice(), root = rootFor(t);
  const archive = join(files.modelDir, '..', SENSEVOICE.filename), name = `${SENSEVOICE.archiveRoot}/test_wavs/zh.wav`;
  await runMediaCommand('tar', ['-xf', archive, '-C', root, name]);
  const audio = await decodeAudio(join(root, name), { sampleRate: 16000 });
  const result = await transcribeSenseVoice(audio.samples, 16000, { autoDownload: false });
  assert.ok(result.words.length > 3, JSON.stringify(result)); assert.match(result.text, /[\p{Script=Han}]/u);
  assert.ok(result.words.every((word) => word.endMs > word.startMs && word.endMs <= audio.durationMs));
  console.log(`SenseVoice: ${result.alignment}, ${result.words.length} timed words, ${Math.round(audio.durationMs)}ms speech`);
});
