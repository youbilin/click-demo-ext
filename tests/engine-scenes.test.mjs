import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, readProject, writeProject, writeAsset, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { addPresetScene, addCodeScene, listVisualSkills } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { openStage, renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { runMediaCommand, pcmToWav, probeMedia } from '../packages/engine/render/media.mjs';
const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
let hasBrowser = false; try { hasBrowser = Boolean(chromiumPath()); } catch { /* Media/browser tests are optional without installed tools. */ }
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
function workspace(t) { const root = mkdtempSync(join(tmpdir(), 'clickvideo-scene-')); t.after(() => rmSync(root, { recursive: true, force: true })); ensureWorkspace(root); writeProject(root, createProject({ projectId: 'scenes', canvas: { width: 640, height: 360, fps: 60 } })); return root; }
const props = {
  'hero-title': { title: '把产品故事讲清楚', subtitle: '录制与配音共用时间轴。', badge: 'ClickVideo' },
  'ranking-board': { title: '本周开源榜单', edition: '第 12 期', items: [{ name: 'ClickVideo', description: '自动制作产品演示', stars: 8200 }, { name: 'Studio', stars: 4200 }] },
  'github-repo-showcase': { name: 'click-demo-ext', owner: 'youbilin', description: '从录制到发布的创作工作台', stars: 8400, history: [50, 300, 2000, 8400], highlights: ['本地工程', '多轨编辑'], languages: [{ name: 'JavaScript', percent: 70, color: '#eed49f' }, { name: 'Rust', percent: 30, color: '#ed8796' }] },
  'code-magic-move': { title: '一条时间轴', before: 'const duration = 1200;\nrender(duration);', after: 'const duration = audio.durationMs;\nrender(duration);', focusLine: 1 },
  'terminal-replay': { title: '开始录制', commands: [{ command: 'clickvideo record', output: '\u001b[32mSession ready\u001b[0m', startMs: 0 }] },
  'metric-counter': { title: '配音与画面自动对齐', value: 60, unit: 'fps', series: [10, 30, 40, 60] },
  'device-3d-stage': { title: '聚焦产品', subtitle: '真实截图，独立运镜。' },
  'split-compare': { title: '前后变化', beforeLabel: '原始步骤', afterLabel: '完成剪辑' },
  'news-editorial': { title: '让创作回到内容', source: 'ClickVideo Studio', summary: '代码场景与实操录屏可以混合编排。', quote: '每一帧都能准确回到指定时间。', facts: ['60fps', '本地渲染'] },
  'outro-cta': { title: '开始你的演示', url: 'github.com/youbilin/click-demo-ext' },
  'bento-feature-grid': { title: '核心能力一览', badge: 'v3', items: [{ title: '双管线渲染', metric: '5×', description: 'Skia 直通硬件编码' }, { title: '本地优先', metric: '100%', description: '零云端依赖' }, { title: '词级字幕', metric: '60fps', description: '渐进扫色高亮' }] },
  'flow-architecture': { title: '从录制到成片', steps: [{ title: '采集', detail: '60fps 硬件抓屏' }, { title: '编排', detail: '多轨精剪与脚本' }, { title: '渲染', detail: '双管线极速出片' }] },
  'problem-solution-split': { title: '为什么升级 v3', problems: ['单进程软编太慢', '切镜生硬缺音效'], solutions: ['Skia + 并行 Worker 硬编', '5 种转场与全局 SFX'], takeaway: '成片提速 5 倍，质感直逼发布会' },
  'kinetic-quote-card': { kicker: '设计理念', quote: '把复杂留给工具，把表达还给内容。', highlight: '把表达还给内容', author: 'ClickVideo v3' },
  'product-spotlight-card': { title: '局部聚焦演示', badge: 'Spotlight', windowTitle: 'ClickVideo Studio', callout: '一键导出 MP4', focusX: 0.55, focusY: 0.45, focusW: 0.32, focusH: 0.24 },
};
test('fifteen visual skills have bounded parameter schemas and reject unsupported props or executable links', (t) => {
  const root = workspace(t); assert.equal(listVisualSkills().length, 15);
  assert.throws(() => addPresetScene(root, { skillId: 'ranking-board', props: { items: [{ stars: 4 }] } }), /name/);
  assert.throws(() => addPresetScene(root, { skillId: 'hero-title', props: { title: 'Hello', unknown: true } }), /not supported/);
  assert.throws(() => addCodeScene(root, { source: '<script src="https://example.test/remote.js"></script><script>window.__CLICKVIDEO_SCENE__={}</script>' }), /local/);
});

test('all fifteen scenes render real Chromium frames and repeat exactly after reverse seeking', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), ids = [];
  for (const [skillId, input] of Object.entries(props)) ids.push(addPresetScene(root, { skillId, props: input, durationMs: 2000 }).sceneId);
  const stage = await openStage(root), timeline = buildTimeline(stage.project);
  try {
    for (const id of ids) {
      const scene = timeline.scenes.find((item) => item.id === id), at = scene.startMs + 1000;
      await stage.seek(at); const expected = await stage.screenshot();
      await stage.seek(scene.startMs + 300); await stage.seek(at); const repeated = await stage.screenshot();
      const kind = stage.project.tracks.visual.find((item) => item.id === id).skillId;
      if (!expected.equals(repeated)) { mkdirSync('.e2e/artifacts', { recursive: true }); writeFileSync(`.e2e/artifacts/${kind}-before.png`, expected); writeFileSync(`.e2e/artifacts/${kind}-after.png`, repeated); }
      assert.ok(expected.equals(repeated), `reverse seek must be deterministic: ${kind}`); assert.ok(expected.length > 3000);
    }
    assert.equal(stage.errors.length, 0); assert.equal(stage.blockedRequests.length, 0);
  } finally { await stage.close(); }
});

test('all four themes and portrait output render without missing fonts or assets', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t); addPresetScene(root, { skillId: 'hero-title', props: props['hero-title'], durationMs: 2000 }); const hashes = [];
  for (const theme of ['obsidian-glass', 'apple-ceramic', 'editorial-paper', 'cyber-terminal']) {
    const project = readProject(root).project; project.canvas.theme = theme; project.tracks.visual[0].theme = theme; writeProject(root, project);
    const stage = await openStage(root, { width: 360, height: 480 });
    try { await stage.seek(1000); hashes.push((await stage.screenshot()).toString('base64').slice(-2000)); assert.equal(stage.errors.length, 0); } finally { await stage.close(); }
  }
  assert.equal(new Set(hashes).size, 4);
});

test('custom scenes virtualize CSS clocks and cannot access parent, network or project configuration', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t), requests = [];
  const server = createServer((req, res) => { requests.push(req.url); res.end('external'); }); server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const result = addCodeScene(root, { durationMs: 2000, source: `<html><head><style>@keyframes move { from{transform:translateX(0)} to{transform:translateX(100px)} } #box{width:80px;height:80px;background:#69d8ef;animation:move 2s linear infinite}</style></head><body><div id="box"></div><div id="clock"></div><script>window.__CLICKVIDEO_SCENE__={async init(){try{parent.document.body.dataset.escaped='yes'}catch{} await fetch('http://127.0.0.1:${server.address().port}/secret').catch(()=>{});},seek(t){document.getElementById('clock').textContent=Date.now()+' / '+performance.now()},destroy(){}}</script></body></html>` });
  const stage = await openStage(root);
  try {
    await stage.seek(1000); const expected = await stage.screenshot();
    const frame = stage.page.frames().find((item) => item.url().includes('/scene/'));
    const firstTransform = await frame.evaluate(() => getComputedStyle(document.getElementById('box')).transform);
    await stage.seek(200); await stage.seek(1000); const repeated = await stage.screenshot();
    const secondTransform = await frame.evaluate(() => getComputedStyle(document.getElementById('box')).transform);
    assert.ok(expected.equals(repeated), `CSS repeat differs: ${firstTransform} / ${secondTransform}`);
    assert.equal(await frame.evaluate(() => Date.now()), 1000); assert.equal(await frame.evaluate(() => document.getAnimations()[0].currentTime), 1000);
    assert.equal(await stage.page.evaluate(() => document.body.dataset.escaped), undefined); assert.equal(requests.length, 0);
    assert.equal((await fetch(`${stage.host.baseUrl}asset/project.json`)).status, 404);
    assert.equal(result.validation.static, true);
  } finally { await stage.close(); }
});

test('a hanging scene is stopped by the frame watchdog', { skip: !hasBrowser }, async (t) => {
  const root = workspace(t);
  addCodeScene(root, { source: '<script>window.__CLICKVIDEO_SCENE__={init(){},seek(t){let value=0;while(value===0){}},destroy(){}}</script>' });
  const stage = await openStage(root), start = Date.now();
  try { await assert.rejects(stage.seek(500), /exceeded/); assert.ok(Date.now() - start < 5000); } finally { await stage.close(); }
});

test('mixed capture/code/video/webcam/caption render exports exact 60fps frames and real AAC; cancellation preserves exports', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const root = workspace(t); addPresetScene(root, { skillId: 'hero-title', props: props['hero-title'], durationMs: 500 });
  const canvas = createCanvas(640, 360), ctx = canvas.getContext('2d'); ctx.fillStyle = '#adc6d8'; ctx.fillRect(0, 0, 640, 360); ctx.fillStyle = '#182c46'; ctx.fillRect(80, 90, 400, 70);
  const before = writeAsset(root, 'frames', canvas.toBuffer('image/png'), 'png', 'capture');
  const videoPath = resolveProjectAsset(root, 'clips/source.mp4');
  await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=60:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath]);
  const voice = writeAsset(root, 'audio/voice', pcmToWav(Float32Array.from({ length: 19200 }, (_, i) => Math.sin(i * .1) * .1)), 'wav', 'voice');
  const project = readProject(root).project;
  project.tracks.visual.push({ id: 'capture', type: 'capture-step', kind: 'input', durationMs: 300, holdMs: 500, frame: { before }, captureStatus: 'ready', ocrStatus: 'skipped',
    nRect: { x: .125, y: .25, w: .625, h: .195 }, input: { typedText: 'ClickVideo', charDelayMs: 15, computedStyle: { fontSizePx: 20 } }, regions: [{ x: .7, y: .7, w: .1, h: .1, mode: 'solid' }] });
  project.tracks.visual.push({ id: 'clip', type: 'video-clip', src: 'clips/source.mp4', durationMs: 500 });
  project.tracks.audio.voiceovers.push({ id: 'voice', sceneId: 'capture', offsetMs: 100, startMs: 600, durationMs: 400, src: voice });
  project.tracks.webcam.push({ id: 'webcam', src: 'clips/source.mp4', startMs: 0, endMs: 2000, mask: 'circle', layout: { sizeFraction: .18 } });
  project.tracks.captions.push({ id: 'caption', startMs: 600, endMs: 1000, text: '产品演示', words: [{ word: '产品', startMs: 600, endMs: 800 }, { word: '演示', startMs: 800, endMs: 1000 }] });
  writeProject(root, createProject(project));
  const expectedCount = Math.ceil(buildTimeline(readProject(root).project).totalMs / 1000 * 60), output = resolveProjectAsset(root, 'exports/mixed.mp4');
  const exported = await renderVideo(root, { outputPath: output });
  const measured = await probeMedia(output); assert.equal(exported.frameCount, expectedCount); assert.equal(measured.streams.find((item) => item.codec_type === 'video').avg_frame_rate, '60/1'); assert.ok(measured.streams.some((item) => item.codec_type === 'audio' && item.codec_name === 'aac'));
  const old = readFileSync(output), controller = new AbortController();
  await assert.rejects(renderVideo(root, { outputPath: output, audio: false, signal: controller.signal, onProgress: () => controller.abort() }), /cancelled/);
  assert.deepEqual(readFileSync(output), old);
});
