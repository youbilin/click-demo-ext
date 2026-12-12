import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createSession } from '../packages/core/model.js';
import { readProject, writeProject, writeAsset } from '../packages/engine/workspace.mjs';
import { writeUserConfig } from '../packages/engine/config/index.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';
import { listenLoopback } from '../packages/engine/net.mjs';
import { startBridge } from '../packages/engine/bridge/index.mjs';
import { handleToolCall } from '../mcp/server.mjs';
import { closeBrowserSessions } from '../mcp/v2-tools.mjs';

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAQ0lEQVR4nO3PQQ0AIAwAsK3/z8wG5mD0Q2qL9mQ3u7vd7g4AAAAAAAAAAAAAgF8DAAAAAAAAAAAAwDcBAAAAAAAAwBsB9sQBAAH2C4gAAAAASUVORK5CYII=';
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function makeToneWav(seconds = 1.0, freq = 320, leadingSilenceSec = 0) {
  const rate = 48000;
  const total = Math.round(rate * (seconds + leadingSilenceSec));
  const silent = Math.round(rate * leadingSilenceSec);
  const pcm = new Float32Array(total);
  for (let i = silent; i < total; i += 1) {
    pcm[i] = Math.sin(((i - silent) / rate) * Math.PI * 2 * freq) * 0.22;
  }
  return pcmToWav(pcm, rate);
}

async function createEnv(t, { withMockTts = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-north-star-'));
  const configDir = join(root, 'config');
  const workspaceDir = join(root, 'projects');
  mkdirSync(workspaceDir, { recursive: true });
  t.after(async () => {
    await closeBrowserSessions().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  });

  const configPatch = { workspaceDir };
  if (withMockTts) {
    const server = createServer(async (req, res) => {
      for await (const _ of req) { /* drain */ }
      if (req.url.endsWith('/audio/speech')) {
        res.setHeader('Content-Type', 'audio/wav');
        res.end(makeToneWav(0.65, 360));
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    });
    const port = await listenLoopback(server);
    t.after(() => server.close());
    configPatch.providers = {
      tts: {
        activeProvider: 'openai-compatible',
        openaiCompatible: { baseUrl: `http://127.0.0.1:${port}/v1` },
      },
    };
  }
  writeUserConfig(configPatch, { configDir });

  const call = async (name, args = {}) => {
    const result = await handleToolCall(name, { configDir, ...args });
    return { ...JSON.parse(result.content[0].text), content: result.content };
  };
  return { root, configDir, workspaceDir, call };
}

test('North Star A: pure Agent + Visual Skills + TTS + cover + deterministic MP4', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const { call } = await createEnv(t, { withMockTts: true });
  const presets = await call('get_user_presets');
  assert.ok(presets.stylePresets);

  const skills = await call('list_visual_skills');
  assert.ok(skills.skills.length >= 10);

  const created = await call('create_project', {
    title: 'GitHub Weekly Radar',
    aspectRatio: '16:9',
    theme: 'obsidian-glass',
    canvas: { width: 640, height: 360, fps: 24 },
  });
  const projectPath = created.projectPath;

  const intro = await call('add_preset_scene', {
    projectPath,
    skillId: 'hero-title',
    props: { title: 'GitHub 本周趋势', subtitle: '零点击自动化视频' },
    durationMs: 600,
  });
  const card = await call('add_preset_scene', {
    projectPath,
    skillId: 'github-repo-showcase',
    props: { name: 'click-demo-ext', owner: 'youbilin', stars: 4820, description: 'AI-Native Studio 2.0', history: [120, 840, 2100, 4820] },
    durationMs: 650,
  });
  assert.equal(intro.validation.deterministic, true);
  assert.equal(card.validation.deterministic, true);

  await call('set_script_blocks', {
    projectPath,
    blocks: [
      { id: 'blk_intro', sceneId: intro.sceneId, text: '欢迎来到本周 GitHub 趋势速览。' },
      { id: 'blk_card', sceneId: card.sceneId, text: '第一个项目是 ClickVideo 开源视频工作室。' },
    ],
  });
  const tts = await call('synthesize_voiceover', { projectPath });
  assert.equal(tts.synthesized, 2);

  const keyframes = await call('render_scene_keyframes', { projectPath, force: true, sceneId: card.sceneId, width: 320, height: 180 });
  assert.equal(keyframes.content.filter((item) => item.type === 'image').length, 3);

  const bgPlan = await call('plan_cover_assets', {
    projectPath,
    agentCall: false,
    provider: 'procedural',
    prompt: 'minimal obsidian studio glow',
  });
  assert.ok(bgPlan.src || bgPlan.asset?.src);

  const cover = await call('compose_cover', {
    projectPath,
    title: 'GitHub 周榜',
    subtitle: 'AI 视频自动生成',
    templates: ['github-radar-card'],
    aspectRatios: ['16:9'],
  });
  assert.ok(cover.candidates?.length >= 1);

  const mp4Path = join(projectPath, 'exports/north-star-a.mp4');
  const rendered = await call('render_video', { projectPath, force: true, outputPath: mp4Path, fps: 24, width: 640, height: 360, audio: true });
  assert.equal(rendered.production.watermark, 'UNREVIEWED');
  assert.ok(existsSync(mp4Path));
  assert.ok(rendered.frameCount > 0);
  const bytes = readFileSync(mp4Path);
  assert.ok(bytes.length > 1024);
  assert.ok(bytes.includes(Buffer.from('ftyp')));
  assert.ok(bytes.includes(Buffer.from('moov')));
});

test('North Star B: mixed capture-step + Code Scene + calm camera + editable typing + TTS + offline HTML', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const { call, workspaceDir } = await createEnv(t, { withMockTts: true });
  const projectPath = join(workspaceDir, 'hybrid_product');
  const base = writeProject(projectPath, createSession({
    projectId: 'hybrid_product',
    title: 'Hybrid Product Launch',
    steps: [
      { id: 'st_1', kind: 'click', label: 'Open workspace', nx: 0.34, ny: 0.42, nRect: { x: 0.30, y: 0.38, w: 0.12, h: 0.06 }, captureStatus: 'ready' },
      { id: 'st_2', kind: 'input', label: 'Enter title', nx: 0.38, ny: 0.46, nRect: { x: 0.30, y: 0.44, w: 0.24, h: 0.05 }, input: { typedText: 'Typo Titl' }, captureStatus: 'ready' },
      { id: 'st_3', kind: 'click', label: 'Publish', nx: 0.42, ny: 0.50, nRect: { x: 0.36, y: 0.48, w: 0.12, h: 0.06 }, captureStatus: 'ready' },
    ],
  }));
  const frameSrc = writeAsset(projectPath, 'frames', Buffer.from(TINY_PNG_B64, 'base64'), 'png', 'step');
  for (const scene of base.tracks.visual) {
    scene.frame = { ...scene.frame, before: frameSrc, after: frameSrc };
  }
  writeProject(projectPath, base);

  await call('add_preset_scene', {
    projectPath,
    skillId: 'hero-title',
    props: { title: 'ClickVideo 2.0' },
    durationMs: 500,
    index: 0,
  });
  await call('update_input_step', { projectPath, stepId: 'st_2', typedText: 'Launch Ready', charDelayMs: 40 });
  const planned = await call('plan_camera_clusters', { projectPath, mode: 'calm' });
  assert.ok(planned.camera.length >= 1);

  const project = readProject(projectPath).project;
  assert.equal(project.tracks.visual[0].type, 'code-scene');
  assert.equal(project.steps[1].input.typedText, 'Launch Ready');

  await call('set_script_blocks', {
    projectPath,
    blocks: [
      { id: 'b1', sceneId: 'st_1', text: '打开工作区。' },
      { id: 'b2', sceneId: 'st_2', text: '输入发布标题。' },
    ],
  });
  const tts = await call('synthesize_voiceover', { projectPath });
  assert.equal(tts.synthesized, 2);

  const picked = await call('select_best_cover_frames', { projectPath });
  assert.ok(picked.products.length >= 1);

  const htmlOut = join(projectPath, 'exports/hybrid-demo.html');
  await call('export_html', { projectPath, outputPath: htmlOut });
  assert.ok(existsSync(htmlOut));
  const html = readFileSync(htmlOut, 'utf8');
  assert.ok(html.includes('Launch Ready'));
  assert.ok(!/<(?:script|img|link|iframe)[^>]+(?:src|href)=["']https?:/i.test(html));
});

test('North Star C: zero-touch Playwright auto_record_web_flow with PII redaction, password masking and mixed Code Scene', { skip: !hasBrowser }, async (t) => {
  const { call } = await createEnv(t);
  const demoServer = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><html><body style="font:16px sans-serif;padding:40px;background:#f8fafc">
      <h1>Acme Billing Console</h1>
      <p>Account: alice@acme.dev</p>
      <input id="proj" placeholder="Project name" style="display:block;margin:12px 0;padding:8px;width:260px" />
      <input id="pwd" type="password" placeholder="Secret" style="display:block;margin:12px 0;padding:8px;width:260px" />
      <button id="save" style="padding:10px 18px;background:#2563eb;color:#fff;border:0;border-radius:8px" onclick="document.getElementById('status').textContent='Saved!'">Save</button>
      <div id="status" style="margin-top:16px"></div>
    </body></html>`);
  });
  const port = await listenLoopback(demoServer);
  t.after(() => demoServer.close());

  const created = await call('create_project', { title: 'Zero Touch Billing Demo' });
  const projectPath = created.projectPath;

  const rec = await call('auto_record_web_flow', {
    projectPath,
    url: `http://127.0.0.1:${port}/`,
    headless: true,
    actions: [
      { type: 'type', selector: '#proj', text: 'Q4 Launch Plan' },
      { type: 'type', selector: '#pwd', text: 'TopSecretPass!99' },
      { type: 'click', selector: '#save', label: 'Click Save' },
      { type: 'capture_result', label: 'Saved state' },
    ],
  });
  assert.ok(Array.isArray(rec.steps) && rec.steps.length >= 4);

  const rawJson = readFileSync(join(projectPath, 'project.json'), 'utf8');
  assert.ok(!rawJson.includes('TopSecretPass!99'), 'password plaintext must never be persisted');
  assert.ok(!rawJson.includes('alice@acme.dev'), 'email PII must never leak into project.json');

  const { project } = readProject(projectPath);
  const inputSteps = project.steps.filter((s) => s.kind === 'input');
  assert.ok(inputSteps.some((s) => s.input?.typedText === 'Q4 Launch Plan' && s.input?.masked === false));
  assert.ok(inputSteps.some((s) => s.input?.masked === true));

  await call('plan_camera_clusters', { projectPath, mode: 'calm' });
  const outro = await call('add_preset_scene', {
    projectPath,
    skillId: 'outro-cta',
    props: { title: '立即体验', url: 'clickvideo.app' },
    durationMs: 500,
  });
  assert.equal(outro.validation.deterministic, true);
});

test('North Star D: human-AI relay teleprompter script, Bridge ADR launch event, known-script VAD silence cut and dubbing status', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const { call, configDir, workspaceDir } = await createEnv(t);
  const bridge = await startBridge({ port: 0, configDir, workspaceDir });
  t.after(() => bridge.close());

  const created = await call('create_project', { title: 'ADR Relay Demo', canvas: { width: 640, height: 360 } });
  const projectPath = created.projectPath;
  const scene = await call('add_preset_scene', {
    projectPath,
    skillId: 'hero-title',
    props: { title: '人机接力配音' },
    durationMs: 800,
  });

  await call('set_teleprompter_script', {
    projectPath,
    mode: 'scene-by-scene',
    teleprompter: { fontSizePx: 30, scrollWpm: 190, mirrorText: false, countdownSec: 3 },
    blocks: [{ id: 'blk_adr', sceneId: scene.sceneId, text: '大家好，欢迎体验人机接力配音棚。', cueNote: '语速自然' }],
  });

  // Connect a WebSocket client simulating Desktop Studio listening for MCP teleprompter launch.
  const { WebSocket } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('ws');
  const baseUrl = `http://127.0.0.1:${bridge.runtime.port}`;
  const headers = { Authorization: `Bearer ${bridge.runtime.token}`, 'Content-Type': 'application/json' };
  const ticketRes = await (await fetch(`${baseUrl}/v1/projects/${created.projectId}/ws-ticket`, { method: 'POST', headers, body: '{}' })).json();
  const ws = new WebSocket(`${baseUrl.replace('http:', 'ws:')}/v1/projects/${created.projectId}/events?ticket=${ticketRes.ticket}`);
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const received = [];
  ws.on('message', (bytes) => received.push(JSON.parse(bytes.toString())));

  const launched = await call('launch_teleprompter_dubbing', { projectPath, mode: 'scene-by-scene', blockId: 'blk_adr' });
  assert.equal(launched.status, 'requested');
  const deadline = Date.now() + 3000;
  while (!received.some((e) => e.type === 'teleprompter.launch') && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(received.some((e) => e.type === 'teleprompter.launch' && e.blockId === 'blk_adr'));

  // Simulate human ADR recording take with leading silence, then run known-script VAD alignment + silence removal.
  const audioSrc = writeAsset(projectPath, 'audio/voice', makeToneWav(0.85, 280, 0.75), 'wav', 'adr_take');
  const current = readProject(projectPath).project;
  current.script.blocks[0].dubbingStatus = 'recorded';
  current.script.blocks[0].takes = [{ id: 'take_1', audioSrc, durationMs: 1600, createdAt: Date.now() }];
  current.tracks.audio.voiceovers.push({
    id: 'vo_adr_1',
    origin: 'recorded',
    sceneId: scene.sceneId,
    blockId: 'blk_adr',
    src: audioSrc,
    startMs: 0,
    durationMs: 1600,
    volume: 1,
  });
  writeProject(projectPath, current);

  const asr = await call('transcribe_audio_track', {
    projectPath,
    trackId: 'vo_adr_1',
    provider: 'script-vad',
    preferScript: true,
    removeSilence: true,
    alignTimeline: true,
  });
  assert.ok(asr.wordCount > 0);

  const status = await call('get_dubbing_status', { projectPath });
  assert.equal(status.pending, 0);
  assert.equal(status.blocks[0].dubbingStatus, 'recorded');
});
