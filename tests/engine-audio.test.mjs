import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { alignKnownScript, parseSubtitles, silenceCuts } from '../packages/core/captions.js';
import { ensureWorkspace, writeAsset, writeProject, readProject, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { DEFAULT_CONFIG, writeUserConfig, getUserPresets, createSecretStore } from '../packages/engine/config/index.mjs';
import { edgeGec } from '../packages/engine/ai-router/edge-gec.mjs';
import { synthesizeEdge } from '../packages/engine/ai-router/edge-tts.mjs';
import { isDashScopeUrl, normalizeDashScopeWords, resolveDashScopeWsUrl, synthesizeDashScope } from '../packages/engine/ai-router/dashscope-tts.mjs';
import { narrationParts, synthesizeVoiceover } from '../packages/engine/ai-router/tts.mjs';
import { pcmToWav, probeMedia, runMediaCommand } from '../packages/engine/render/media.mjs';
import { duckingEnvelope, mixProjectAudio, exportMuxedVideo, normalizedVoice, synthesizeSfx } from '../packages/engine/render/audio-mixer.mjs';

const { WebSocket, WebSocketServer } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0 && spawnSync('ffprobe', ['-version'], { windowsHide: true }).status === 0;
function workspace(t) { const root = mkdtempSync(join(tmpdir(), 'clickvideo-audio-')); t.after(() => rmSync(root, { recursive: true, force: true })); ensureWorkspace(root); return root; }
function tone(durationMs, frequency = 800, volume = 0.1) {
  return Float32Array.from({ length: durationMs * 48 }, (_, i) => Math.sin(2 * Math.PI * frequency * i / 48000) * volume);
}

test('configuration rejects plaintext credentials and URL credentials; revision checks preserve previous settings', async (t) => {
  const root = workspace(t);
  assert.throws(() => writeUserConfig({ providers: { tts: { openaiCompatible: { apiKey: 'sample-secret' } } } }, { configDir: root }), /OS vault/);
  assert.throws(() => writeUserConfig({ providers: { tts: { openaiCompatible: { extraHeaders: { 'X-Api-Key': 'sample-secret' } } } } }, { configDir: root }), /OS vault/);
  assert.throws(() => writeUserConfig({ providers: { tts: { openaiCompatible: { baseUrl: 'https://user:pass@example.test/v1' } } } }, { configDir: root }), /credentials/);
  const config = writeUserConfig({ stylePresets: { defaultTheme: 'apple-ceramic' } }, { configDir: root, expectedRevision: 0 });
  assert.equal(config.revision, 1);
  assert.throws(() => writeUserConfig({ stylePresets: { defaultTheme: 'cyber-terminal' } }, { configDir: root, expectedRevision: 0 }), /changed/);
  assert.equal(getUserPresets(root).stylePresets.defaultTheme, 'apple-ceramic');
  assert.ok(!JSON.stringify(getUserPresets(root)).includes('secretRef'));
});

test('Windows vault performs a real DPAPI round trip without writing plaintext', { skip: process.platform !== 'win32' }, async (t) => {
  const root = workspace(t), store = createSecretStore(root), credential = 'private-test-value-中文';
  await store.set('clickvideo:tts:test', credential);
  assert.equal(await store.get('clickvideo:tts:test'), credential);
  assert.ok(store.has('clickvideo:tts:test'));
  const { readdirSync } = await import('node:fs');
  for (const name of readdirSync(join(root, 'secrets'))) assert.ok(!readFileSync(join(root, 'secrets', name)).includes(Buffer.from(credential)));
  store.delete('clickvideo:tts:test'); assert.equal(await store.get('clickvideo:tts:test'), null);
});

test('Edge GEC v2 matches independent upstream vectors and five-minute buckets', () => {
  assert.equal(edgeGec(0), '52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6');
  assert.equal(edgeGec(1730000000), '50065ABF67B90F95-49BDAF24D28ECEB38DAEEC84DEAA71E91F92945EA8A47921C58FB4F8F79A4F5E');
  assert.equal(edgeGec(1796947200), edgeGec(1796947499)); assert.notEqual(edgeGec(1796947200), edgeGec(1796947500));
});

test('Edge WebSocket waits for turn.end, parses native word timings and discards truncated audio', async (t) => {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(server, 'listening'); t.after(() => server.close());
  let truncated = false;
  server.on('connection', (socket) => socket.on('message', (raw) => {
    if (!raw.toString().includes('Path:ssml')) return;
    assert.ok(raw.toString().includes('测试 &amp; UI'));
    const headers = Buffer.from('Path:audio\r\nContent-Type:audio/mpeg\r\n'), binary = Buffer.alloc(2 + headers.length + 32);
    binary.writeUInt16BE(headers.length); headers.copy(binary, 2); binary.fill(9, 2 + headers.length);
    socket.send(binary);
    socket.send(`Path:audio.metadata\r\n\r\n${JSON.stringify({ Metadata: [{ Type: 'WordBoundary', Data: { Offset: 1200000, Duration: 3200000, text: { Text: '测试' } } }] })}`);
    if (truncated) socket.close(); else socket.send('Path:turn.end\r\n\r\n');
  }));
  const options = { websocketFactory: (_url, settings) => new WebSocket(`ws://127.0.0.1:${server.address().port}`, settings) };
  const result = await synthesizeEdge('测试 & UI', options);
  assert.equal(result.audio.length, 32); assert.deepEqual(result.words[0], { word: '测试', startMs: 120, endMs: 440, emphasis: false });
  truncated = true; await assert.rejects(synthesizeEdge('测试 & UI', options), /incomplete audio/);
});

test('Alibaba Cloud Bailian / DashScope WebSocket TTS derives endpoint, streams duplex events and normalizes native word timings', async (t) => {
  assert.equal(isDashScopeUrl('https://ws-abc.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'), true);
  assert.equal(isDashScopeUrl('https://dashscope.aliyuncs.com/compatible-mode/v1'), true);
  assert.equal(isDashScopeUrl('https://api.openai.com/v1'), false);
  assert.equal(resolveDashScopeWsUrl('https://ws-abc.cn-beijing.maas.aliyuncs.com/compatible-mode/v1'), 'wss://ws-abc.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
  assert.equal(resolveDashScopeWsUrl('wss://ws-abc.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference'), 'wss://ws-abc.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');

  const normalized = normalizeDashScopeWords(new Map([[0, [
    { text: '你', begin_time: 80, end_time: 220 },
    { text: '好', begin_time: 220, end_time: 340 },
    { text: '！ClickVideo', begin_time: 400, end_time: 980 },
  ]]]));
  assert.deepEqual(normalized.map((w) => w.word), ['你', '好！', 'ClickVideo']);

  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(server, 'listening'); t.after(() => server.close());
  let seenAuth = '', seenModel = '', seenInstruction = '';
  server.on('connection', (socket, req) => {
    seenAuth = req.headers.authorization || '';
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      const taskId = msg.header.task_id;
      if (msg.header.action === 'run-task') {
        seenModel = msg.payload.model;
        seenInstruction = msg.payload.parameters.instruction || '';
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-started' }, payload: {} }));
      } else if (msg.header.action === 'finish-task') {
        socket.send(Buffer.alloc(48, 7));
        socket.send(JSON.stringify({
          header: { task_id: taskId, event: 'result-generated' },
          payload: { output: { type: 'sentence-end', sentence: { index: 0, words: [
            { text: '丝', begin_time: 50, end_time: 180 },
            { text: '滑', begin_time: 180, end_time: 340 },
          ] } } },
        }));
        socket.send(JSON.stringify({ header: { task_id: taskId, event: 'task-finished' }, payload: {} }));
      }
    });
  });
  const result = await synthesizeDashScope('丝滑演示', {
    apiKey: 'test-bailian-key',
    baseUrl: `http://127.0.0.1:${server.address().port}/compatible-mode/v1`,
    model: 'qwen-audio-3.1-tts-flash',
    voice: 'longanhuan_v3.1',
    instructions: '请用清晰自然的科技视频口吻朗读。',
  });
  assert.equal(seenAuth, 'bearer test-bailian-key');
  assert.equal(seenModel, 'qwen-audio-3.1-tts-flash');
  assert.equal(seenInstruction, '请用清晰自然的科技视频口吻朗读。');
  assert.equal(result.audio.length, 48);
  assert.equal(result.alignment, 'provider');
  assert.deepEqual(result.words, [
    { word: '丝', startMs: 50, endMs: 180, emphasis: false },
    { word: '滑', startMs: 180, endMs: 340, emphasis: false },
  ]);
});

test('known-script VAD follows speech regions, retains Unicode words and imports SRT/VTT', () => {
  const samples = new Float32Array(48000 * 2); samples.set(tone(300), 4800); samples.set(tone(400), 48000);
  const aligned = alignKnownScript('ClickVideo 自动生成字幕。', samples);
  assert.equal(aligned.alignment, 'vad-estimated'); assert.equal(aligned.words[0].word, 'ClickVideo');
  assert.ok(aligned.words[0].startMs >= 100); assert.ok(aligned.words.at(-1).endMs <= 1420);
  assert.deepEqual(silenceCuts(samples), [{ startMs: 490, endMs: 910, reason: 'silence' }]);
  const srt = parseSubtitles('1\n00:00:01,000 --> 00:00:03,000\n产品演示\n\n'); assert.equal(srt[0].startMs, 1000);
  assert.equal(parseSubtitles('WEBVTT\n\n00:01.000 --> 00:03.000 align:center\nHello world\n')[0].words.length, 2);
  assert.throws(() => parseSubtitles('00:00:03,000 --> 00:00:01,000\nbad'), /follow/);
  assert.deepEqual(narrationParts('第一句 [pause:0.5s] 第二句'), [{ text: '第一句' }, { pauseMs: 500 }, { text: '第二句' }]);
});

test('real compatible API, measured duration, bounded synthesis and incremental cache survive a one-sentence edit', { skip: !hasFfmpeg }, async (t) => {
  const root = workspace(t), requests = []; let active = 0, peak = 0;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); requests.push(body); active++; peak = Math.max(peak, active);
    assert.equal(req.url, '/v1/audio/speech'); assert.equal(req.headers.authorization, 'Bearer test-vault-value');
    setTimeout(() => { res.setHeader('Content-Type', 'audio/wav'); res.end(pcmToWav(tone(body.input === '长解说' ? 14500 : 1000))); active--; }, 25);
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const config = structuredClone(DEFAULT_CONFIG); config.providers.tts.activeProvider = 'openai-compatible';
  Object.assign(config.providers.tts.openaiCompatible, { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, secretRef: 'clickvideo:test' });
  const options = { config, concurrency: 2, secretStore: { get: async () => 'test-vault-value' } };
  writeProject(root, createProject({ projectId: 'audio_project', script: { blocks: Array.from({ length: 5 }, (_, i) => ({ id: `b${i}`, sceneId: `s${i}`, text: `介绍产品 ${i}` })) },
    tracks: { visual: Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, type: 'code-scene', entry: `scenes/s${i}/index.html`, durationMs: 500 })) } }));
  let result = await synthesizeVoiceover(root, options); assert.equal(result.synthesized, 5); assert.equal(requests.length, 5); assert.ok(peak <= 2);
  let project = readProject(root).project;
  assert.equal(project.tracks.audio.voiceovers[0].durationMs, 1000);
  assert.equal(project.tracks.visual[0].durationMs, 1370); assert.ok(project.tracks.captions.length >= 5);
  result = await synthesizeVoiceover(root, options); assert.equal(result.cacheHits, 5); assert.equal(requests.length, 5);
  project = readProject(root).project; project.script.blocks[2].text = '长解说'; writeProject(root, project);
  result = await synthesizeVoiceover(root, options); assert.equal(result.cacheHits, 4); assert.equal(requests.length, 6);
  project = readProject(root).project; assert.equal(project.tracks.visual[2].durationMs, 14870);
  assert.ok(!readFileSync(join(root, 'project.json'), 'utf8').includes('test-vault-value'));
  assert.ok(project.tracks.captions.every((cue) => cue.words.every((word) => word.endMs <= cue.endMs)));
  const bad = resolveProjectAsset(root, project.tracks.audio.voiceovers[0].src); writeFileSync(bad, Buffer.from('damaged audio'));
  result = await synthesizeVoiceover(root, options); assert.equal(result.cacheHits, 4); assert.equal(requests.length, 7);
  assert.equal((await probeMedia(bad)).durationMs, 1000);
});

test('long capture voiceovers stay audible and the deterministic mixer exports real stereo AAC', { skip: !hasFfmpeg }, async (t) => {
  const root = workspace(t);
  const voiceSrc = writeAsset(root, 'audio/voice', pcmToWav(tone(1000, 800)), 'wav', 'voice');
  const bgmSrc = writeAsset(root, 'audio/bgm', pcmToWav(tone(2000, 200, 0.2)), 'wav', 'music');
  const project = writeProject(root, createProject({ projectId: 'mixed', tracks: {
    visual: [{ id: 'capture', type: 'capture-step', durationMs: 300, holdMs: 1700 }],
    audio: { voiceovers: [{ id: 'voice', sceneId: 'capture', offsetMs: 200, startMs: 200, durationMs: 1000, src: voiceSrc }],
      bgm: [{ src: bgmSrc, startMs: 0, endMs: 2000, baseVolume: 0.5, fadeInMs: 0, fadeOutMs: 0 }], sfx: [{ type: 'generated', enabled: false }] },
  } }));
  const mixed = await mixProjectAudio(root, { durationMs: 2000, includeSamples: true });
  const info = await probeMedia(mixed.outputPath); assert.equal(info.durationMs, 2000); assert.equal(info.streams[0].channels, 2);
  const amplitude = (startMs) => { let x = 0; for (let i = startMs * 48; i < (startMs + 100) * 48; i++) x += mixed.samples[i * 2] * Math.sin(2 * Math.PI * 200 * i / 48000); return Math.abs(x / 4800 * 2); };
  assert.ok(amplitude(650) < amplitude(1750) * 0.4, 'music must duck while voice is active');
  const normalized = await normalizedVoice(resolveProjectAsset(root, voiceSrc), root);
  const normalizedSrc = writeAsset(root, 'audio/voice', pcmToWav(normalized.samples), 'wav', 'verified');
  const measured = await runMediaCommand('ffmpeg', ['-hide_banner', '-i', resolveProjectAsset(root, normalizedSrc), '-af', 'loudnorm=I=-14:TP=-1:print_format=json', '-f', 'null', '-']);
  const loudness = JSON.parse(/\{\s*"input_i"[\s\S]*?\}/.exec(measured.stderr)[0]);
  assert.ok(Math.abs(Number(loudness.input_i) + 14) < 0.8, 'voice integrated loudness must approach -14 LUFS');
  const video = join(root, 'exports', 'silent.mp4'), output = join(root, 'exports', 'final.mp4');
  await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=60:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video]);
  const exported = await exportMuxedVideo(video, mixed.outputPath, output);
  assert.ok(exported.streams.some((stream) => stream.codec_type === 'audio' && stream.codec_name === 'aac'));
  assert.equal(exported.streams.find((stream) => stream.codec_type === 'video').nb_frames, '120');
  const long = structuredClone(project); long.tracks.audio.voiceovers[0].durationMs = 15000;
  assert.ok(buildTimeline(long).scenes[0].holdMs > 12000);
  assert.deepEqual(synthesizeSfx('typing'), synthesizeSfx('typing'));
  const envelope = duckingEnvelope(tone(1000), 48000); assert.ok(envelope.values.at(-1) < 0.21);
});

test('media subprocess cancellation is bounded and never invokes a shell', async () => {
  const controller = new AbortController();
  const command = runMediaCommand(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { signal: controller.signal });
  controller.abort(); await assert.rejects(command, /cancelled/);
});
