import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, readProject, writeAsset, writeProject } from '../packages/engine/workspace.mjs';
import { createSecretStore, getUserPresets, readUserConfig, resolveDashScopeProfile, writeUserConfig } from '../packages/engine/config/index.mjs';
import { normalizeDashScopeWords, stripSpeechControlTags } from '../packages/engine/ai-router/dashscope-tts.mjs';
import { synthesizeText } from '../packages/engine/ai-router/tts.mjs';
import { planCoverAssets, requestDashScopeImage } from '../packages/engine/ai-router/image.mjs';
import { transcribeAudioTrack, transcribeDashScopeAsr } from '../packages/engine/ai-router/asr.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function tempDir(t, prefix = 'clickvideo-m3-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memorySecretStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async set(ref, secret) { map.set(ref, secret); return { secretRef: ref }; },
    async get(ref) { return map.get(ref) || null; },
    has(ref) { return map.has(ref); },
    delete(ref) { return map.delete(ref); },
  };
}

class MockSocket extends EventEmitter {
  constructor(handler) {
    super();
    this.readyState = 1;
    this.sent = [];
    this.binaryBytes = 0;
    queueMicrotask(() => this.emit('open'));
    this._handler = handler;
  }
  send(data) {
    if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
      this.binaryBytes += data.length;
      this._handler(this, { binary: Buffer.from(data) });
    } else {
      const msg = JSON.parse(String(data));
      this.sent.push(msg);
      this._handler(this, { json: msg });
    }
  }
  terminate() {
    this.readyState = 3;
  }
}

test('Bailian one-key shared credential model propagates to TTS, ImageGen, and ASR without leaking secrets', async (t) => {
  const configDir = tempDir(t, 'cv-m3-cfg-');
  const vault = createSecretStore(configDir, {
    protect: (b) => Buffer.from(b).reverse(),
    unprotect: (b) => Buffer.from(b).reverse(),
  });
  await vault.set('clickvideo:dashscope:primary', 'sk-bailian-test-secret-001');
  writeUserConfig({
    providers: {
      dashscope: { baseUrl: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', secretRef: 'clickvideo:dashscope:primary' },
      tts: { activeProvider: 'dashscope-tts', dashscopeTts: { useSharedDashScope: true } },
      imageGen: { agentCallPolicy: 'engine', activeProvider: 'dashscope-image', dashscopeImage: { useSharedDashScope: true } },
      asr: { activeProvider: 'dashscope-asr', dashscopeAsr: { useSharedDashScope: true } },
    },
  }, { configDir });

  const cfg = readUserConfig(configDir);
  const ttsProfile = resolveDashScopeProfile(cfg, cfg.providers.tts.dashscopeTts);
  const imgProfile = resolveDashScopeProfile(cfg, cfg.providers.imageGen.dashscopeImage);
  const asrProfile = resolveDashScopeProfile(cfg, cfg.providers.asr.dashscopeAsr);
  assert.equal(ttsProfile.baseUrl, 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(ttsProfile.secretRef, 'clickvideo:dashscope:primary');
  assert.equal(imgProfile.secretRef, 'clickvideo:dashscope:primary');
  assert.equal(asrProfile.secretRef, 'clickvideo:dashscope:primary');

  // Public presets never expose secretRef or plaintext secret, yet report hasCredential
  const presets = getUserPresets(configDir);
  const serialized = JSON.stringify(presets);
  assert.ok(!serialized.includes('secretRef'));
  assert.ok(!serialized.includes('sk-bailian-test-secret-001'));
  assert.equal(presets.providers.dashscope.hasCredential, true);
  assert.equal(presets.providers.tts.dashscopeTts.hasCredential, true);
  assert.equal(presets.providers.imageGen.dashscopeImage.hasCredential, true);
  assert.equal(presets.providers.asr.dashscopeAsr.hasCredential, true);
});

test('TTS speech control & paralinguistic tags are preserved for Bailian, stripped for other engines, and never leak into captions', { skip: !hasFfmpeg }, async (t) => {
  assert.equal(stripSpeechControlTags('[excited] 欢迎使用 [laughing] ClickVideo！[sighing]'), '欢迎使用 ClickVideo！');

  // Split-token control tags in provider words are completely stripped
  const words = normalizeDashScopeWords(new Map([[0, [
    { text: '[', begin_time: 0, end_time: 40 },
    { text: 'excited', begin_time: 40, end_time: 120 },
    { text: ']', begin_time: 120, end_time: 160 },
    { text: '欢迎', begin_time: 160, end_time: 420 },
    { text: '[laughing]', begin_time: 420, end_time: 600 },
    { text: '体验', begin_time: 600, end_time: 860 },
    { text: '！', begin_time: 860, end_time: 920 },
  ]]]));
  assert.deepEqual(words.map((w) => w.word), ['欢迎', '体验！']);
  assert.equal(words[0].startMs, 160);
  assert.equal(words[1].startMs, 600);

  const projectDir = tempDir(t, 'cv-m3-tts-');
  const configDir = tempDir(t, 'cv-m3-tts-cfg-');
  ensureWorkspace(projectDir);
  const wav = pcmToWav(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 0.08) * 0.2));
  const seenDash = [];
  const seenEdge = [];

  // 1) DashScope receives [excited] and [laughing], but captions strip them and preserve **emphasis**
  const dashResult = await synthesizeText(projectDir, '[excited] 欢迎体验 **极速渲染** [pause:0.3s] [laughing] 太快了！', {
    configDir,
    provider: 'dashscope-tts',
    providerRequest: async (text) => {
      seenDash.push(text);
      return { audio: wav, extension: 'wav', words: [], alignment: 'vad-estimated' };
    },
  });
  assert.ok(seenDash[0].includes('[excited]'));
  assert.ok(seenDash[1].includes('[laughing]'));
  assert.ok(!seenDash[0].includes('**'));
  assert.ok(!dashResult.words.some((w) => /\[|\]|excited|laughing|\*/i.test(w.word)));
  assert.ok(dashResult.words.some((w) => w.emphasis === true));

  // 2) Non-DashScope provider gets control tags stripped before speech synthesis
  await synthesizeText(projectDir, '[excited] 大家好 [sighing] 开始演示。', {
    configDir,
    provider: 'edge-tts-builtin',
    providerRequest: async (text) => {
      seenEdge.push(text);
      return { audio: wav, extension: 'wav', words: [], alignment: 'vad-estimated' };
    },
  });
  assert.equal(seenEdge[0], '大家好 开始演示。');
});

test('Wanx / Qwen-Image async submission, polling, safe download, and cancellation work cleanly', async (t) => {
  const pngBytes = (() => { const c = createCanvas(320, 180); const g = c.getContext('2d'); g.fillStyle = '#0ea5e9'; g.fillRect(0, 0, 320, 180); return c.toBuffer('image/png'); })();
  let pollCount = 0;
  let lastAuth = '';
  let lastAsyncHeader = '';

  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/services/aigc/text2image/image-synthesis') {
      lastAuth = req.headers.authorization || '';
      lastAsyncHeader = req.headers['x-dashscope-async'] || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ output: { task_id: 'task_wanx_001', task_status: 'PENDING' } }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/tasks/task_wanx_001') {
      pollCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (pollCount < 2) {
        res.end(JSON.stringify({ output: { task_id: 'task_wanx_001', task_status: 'RUNNING' } }));
      } else {
        res.end(JSON.stringify({
          output: {
            task_id: 'task_wanx_001',
            task_status: 'SUCCEEDED',
            results: [{ url: `http://127.0.0.1:${server.address().port}/generated/bg.png` }],
          },
        }));
      }
      return;
    }
    if (req.method === 'GET' && req.url === '/generated/bg.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(pngBytes);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());

  const projectDir = tempDir(t, 'cv-m3-img-');
  const configDir = tempDir(t, 'cv-m3-img-cfg-');
  ensureWorkspace(projectDir);
  writeProject(projectDir, createProject({ projectId: 'm3img' }));

  const secretStore = memorySecretStore({ 'clickvideo:dashscope:primary': 'sk-shared-wanx-key' });
  const baseUrl = `http://127.0.0.1:${server.address().port}/compatible-mode/v1`;
  writeUserConfig({
    providers: {
      dashscope: { baseUrl, secretRef: 'clickvideo:dashscope:primary' },
      imageGen: { agentCallPolicy: 'engine', activeProvider: 'dashscope-image', dashscopeImage: { model: 'wanx2.1-t2i-turbo', useSharedDashScope: true } },
    },
  }, { configDir });

  const planned = await planCoverAssets(projectDir, { configDir, secretStore, pollDelayMs: 15 });
  assert.equal(planned.status, 'ready');
  assert.equal(planned.provider, 'dashscope-image');
  assert.equal(planned.width, 320);
  assert.equal(planned.height, 180);
  assert.equal(pollCount, 2);
  assert.equal(lastAuth, 'Bearer sk-shared-wanx-key');
  assert.equal(lastAsyncHeader, 'enable');

  // Cancellation aborts cleanly
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    requestDashScopeImage('backdrop', { baseUrl, secretRef: 'clickvideo:dashscope:primary', model: 'wanx2.1-t2i-turbo' }, { secretStore, signal: controller.signal }),
    /cancelled/,
  );
});

test('Bailian Cloud ASR streams 16kHz PCM over duplex WebSocket and feeds word alignment + script correction', { skip: !hasFfmpeg }, async (t) => {
  const projectDir = tempDir(t, 'cv-m3-asr-');
  const configDir = tempDir(t, 'cv-m3-asr-cfg-');
  ensureWorkspace(projectDir);
  const voiceWav = pcmToWav(Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i * 0.12) * 0.25), 16000, 1);
  const voiceSrc = writeAsset(projectDir, 'audio/voice', voiceWav, 'wav', 'mic');
  writeProject(projectDir, createProject({
    projectId: 'm3asr',
    tracks: {
      visual: [{ id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 2000 }],
      audio: { voiceovers: [{ id: 'vo1', origin: 'recorded', sceneId: 's1', src: voiceSrc, startMs: 0, durationMs: 1000, volume: 1 }] },
    },
    script: { blocks: [{ id: 'b1', sceneId: 's1', voiceoverId: 'vo1', text: '[excited] ClickVideo 极速渲染' }] },
  }));

  const secretStore = memorySecretStore({ 'clickvideo:dashscope:primary': 'sk-shared-asr-key' });
  writeUserConfig({
    providers: {
      dashscope: { baseUrl: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', secretRef: 'clickvideo:dashscope:primary' },
      asr: { activeProvider: 'dashscope-asr', dashscopeAsr: { model: 'paraformer-realtime-v2', useSharedDashScope: true } },
    },
  }, { configDir });

  let capturedUrl = '';
  let capturedHeaders = null;
  let capturedPcmBytes = 0;

  const mockWsFactory = (url, opts) => {
    capturedUrl = url;
    capturedHeaders = opts.headers;
    return new MockSocket((sock, ev) => {
      if (ev.json?.header?.action === 'run-task') {
        assert.equal(ev.json.payload.model, 'paraformer-realtime-v2');
        assert.equal(ev.json.payload.parameters.sample_rate, 16000);
        queueMicrotask(() => sock.emit('message', JSON.stringify({ header: { event: 'task-started' } })));
      } else if (ev.binary) {
        capturedPcmBytes += ev.binary.length;
      } else if (ev.json?.header?.action === 'finish-task') {
        queueMicrotask(() => {
          sock.emit('message', JSON.stringify({
            header: { event: 'result-generated' },
            payload: {
              output: {
                sentence: {
                  sentence_id: 0,
                  sentence_end: true,
                  text: 'click video 极速渲染',
                  words: [
                    { text: 'click', begin_time: 80, end_time: 260 },
                    { text: 'video', begin_time: 260, end_time: 460 },
                    { text: '极速', begin_time: 460, end_time: 700 },
                    { text: '渲染', begin_time: 700, end_time: 940 },
                  ],
                },
              },
            },
          }));
          sock.emit('message', JSON.stringify({ header: { event: 'task-finished' } }));
        });
      }
    });
  };

  // Direct protocol test
  const direct = await transcribeDashScopeAsr(
    new Float32Array(16000),
    16000,
    { baseUrl: 'https://ws-demo.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', secretRef: 'clickvideo:dashscope:primary', model: 'paraformer-realtime-v2' },
    { secretStore, websocketFactory: mockWsFactory },
  );
  assert.equal(capturedUrl, 'wss://ws-demo.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference');
  assert.equal(capturedHeaders.Authorization, 'bearer sk-shared-asr-key');
  assert.equal(capturedPcmBytes, 32000);
  assert.equal(direct.alignment, 'provider');
  assert.equal(direct.words.length, 4);

  // End-to-end transcribeAudioTrack with scriptAwareCorrection & zero leaked [excited] tag
  const result = await transcribeAudioTrack(projectDir, {
    configDir,
    secretStore,
    provider: 'dashscope-asr',
    preferScript: false,
    websocketFactory: mockWsFactory,
  });
  assert.equal(result.provider, 'dashscope-asr');
  assert.ok(!result.words.some((w) => /excited|\[|\]/i.test(w.word)));
  assert.ok(result.words.some((w) => w.word === 'ClickVideo'));
  const saved = readProject(projectDir).project;
  assert.ok(saved.tracks.captions.length >= 1);
  assert.ok(!JSON.stringify(saved).includes('sk-shared-asr-key'));
});
