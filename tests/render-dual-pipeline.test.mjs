import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, readProject, writeProject, writeAsset, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { addPresetScene } from '../packages/engine/scenes.mjs';
import { chromiumPath } from '../packages/engine/browser.mjs';
import { renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { clearEncoderCache, platformEncoders, probeHardwareEncoders, resolveEncoder, videoCodecArgs } from '../packages/engine/render/hw-encoder.mjs';
import { planRenderSegments, resolveRenderConfig } from '../packages/engine/render/planner.mjs';
import { pcmToWav, probeMedia, runMediaCommand } from '../packages/engine/render/media.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
let hasBrowser = false;
try { hasBrowser = Boolean(chromiumPath()); } catch {}
const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function workspace(t, canvas = { width: 640, height: 360, fps: 30 }) {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-dual-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  ensureWorkspace(root);
  writeProject(root, createProject({ projectId: 'dual', canvas }));
  return root;
}

function makeFramePng(width, height, bg, accent) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = accent;
  ctx.fillRect(Math.round(width * 0.12), Math.round(height * 0.2), Math.round(width * 0.6), Math.round(height * 0.25));
  return canvas.toBuffer('image/png');
}

test('hw-encoder resolves platform priority, probes real availability, caches result, and validates overrides', async () => {
  assert.deepEqual(platformEncoders('win32'), ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264']);
  assert.deepEqual(platformEncoders('darwin'), ['h264_videotoolbox', 'libx264']);
  assert.deepEqual(platformEncoders('linux'), ['h264_nvenc', 'h264_vaapi', 'libx264']);
  await assert.rejects(() => resolveEncoder('invalid_codec'), /Unsupported video encoder/);
  assert.equal(await resolveEncoder('libx264'), 'libx264');
  assert.ok(videoCodecArgs('libx264', { preset: 'draft' }).includes('ultrafast'));
  assert.ok(videoCodecArgs('h264_nvenc', { preset: 'master' }).includes('h264_nvenc'));
  assert.ok(videoCodecArgs('h264_qsv', { preset: 'master', segment: true }).includes('nv12'));

  if (!hasFfmpeg) return;
  clearEncoderCache();
  const first = await probeHardwareEncoders({ force: true });
  assert.ok(first.available.length >= 1);
  assert.ok(first.selected);
  const cached = await probeHardwareEncoders();
  assert.equal(cached.probedAt, first.probedAt);
});

test('planner resolves draft/master presets and classifies pure skia, parallel dom, and hybrid segments', () => {
  const project = createProject({
    projectId: 'plan',
    canvas: { width: 1920, height: 1080, fps: 60 },
    tracks: {
      visual: [
        { id: 'c1', type: 'capture-step', durationMs: 1000, holdMs: 500, frame: { before: 'frames/a.png' } },
        { id: 's1', type: 'code-scene', entry: 'scenes/s1/index.html', durationMs: 4000 },
        { id: 'v1', type: 'video-clip', src: 'clips/a.mp4', durationMs: 1000 },
      ],
    },
  });
  const draft = resolveRenderConfig(project, { preset: 'draft' });
  assert.equal(draft.width, 1280);
  assert.equal(draft.height, 720);
  assert.equal(draft.fps, 30);

  const master = resolveRenderConfig(project, { preset: 'master' });
  assert.equal(master.width, 1920);
  assert.equal(master.height, 1080);
  assert.equal(master.fps, 60);

  const timeline = buildTimeline(project);
  const frameCount = Math.ceil((timeline.totalMs / 1000) * 60);
  const hybrid = planRenderSegments(project, timeline, { fps: 60, frameCount, pipeline: 'auto', maxWorkers: 3, preset: 'master' });
  assert.equal(hybrid.mode, 'hybrid');
  assert.equal(hybrid.segments[0].track, 'skia');
  assert.equal(hybrid.segments.at(-1).track, 'skia');
  assert.ok(hybrid.segments.filter((s) => s.track === 'dom').length >= 2);
  assert.equal(hybrid.segments[0].startFrame, 0);
  assert.equal(hybrid.segments.at(-1).endFrame, frameCount);

  const forced = planRenderSegments(project, timeline, { fps: 60, frameCount, pipeline: 'chromium', maxWorkers: 3, preset: 'master' });
  assert.equal(forced.mode, 'chromium');
  assert.equal(forced.segments.length, 1);
  assert.equal(forced.segments[0].track, 'dom');
});

test('pure capture-step project routes to Skia Fast Track with exact frames, AAC audio, redaction and captions', { skip: !hasFfmpeg }, async (t) => {
  const root = workspace(t, { width: 640, height: 360, fps: 30 });
  const before1 = writeAsset(root, 'frames', makeFramePng(640, 360, '#102030', '#38bdf8'), 'png', 'step1');
  const before2 = writeAsset(root, 'frames', makeFramePng(640, 360, '#1b1d36', '#a855f7'), 'png', 'step2');
  const voice = writeAsset(root, 'audio/voice', pcmToWav(Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * 0.08) * 0.12)), 'wav', 'voice');
  const project = readProject(root).project;
  project.tracks.visual.push(
    { id: 's1', type: 'capture-step', kind: 'click', durationMs: 600, holdMs: 400, frame: { before: before1 }, captureStatus: 'ready', ocrStatus: 'skipped', nRect: { x: 0.15, y: 0.25, w: 0.4, h: 0.2 }, regions: [{ x: 0.65, y: 0.65, w: 0.2, h: 0.2, mode: 'solid' }] },
    { id: 's2', type: 'capture-step', kind: 'input', durationMs: 600, holdMs: 400, frame: { before: before2 }, captureStatus: 'ready', ocrStatus: 'skipped', nRect: { x: 0.15, y: 0.25, w: 0.4, h: 0.2 }, input: { typedText: 'ClickVideo v3', charDelayMs: 25, computedStyle: { fontSizePx: 18 } } },
  );
  project.tracks.audio.voiceovers.push({ id: 'v1', sceneId: 's1', startMs: 100, durationMs: 1000, src: voice });
  project.tracks.captions.push(
    { id: 'cap1', startMs: 100, endMs: 1200, text: '极速 Skia 渲染', words: [{ word: '极速', startMs: 100, endMs: 400 }, { word: 'Skia', startMs: 400, endMs: 800, emphasis: true }, { word: '渲染', startMs: 800, endMs: 1200 }] },
  );
  writeProject(root, createProject(project));

  const events = [];
  const output = resolveProjectAsset(root, 'exports/skia-only.mp4');
  const expectedCount = Math.ceil((buildTimeline(readProject(root).project).totalMs / 1000) * 30);
  const res = await renderVideo(root, { outputPath: output, onProgress: (e) => events.push(e) });
  assert.equal(res.pipeline, 'skia');
  assert.equal(res.frameCount, expectedCount);
  assert.ok(events.length > 0);
  assert.equal(events.at(-1).pipeline, 'skia');
  assert.ok(events.at(-1).fpsMeasured > 0);

  const measured = await probeMedia(output);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === 'video').nb_frames), expectedCount);
  assert.ok(measured.streams.some((s) => s.codec_type === 'audio' && s.codec_name === 'aac'));

  // No leftover temporary segment files
  const exportFiles = readdirSync(resolveProjectAsset(root, 'exports'));
  assert.equal(exportFiles.filter((f) => f.startsWith('.seg_') || f.startsWith('.render_') || f.startsWith('.concat_')).length, 0);
});

test('hybrid project (capture + code-scene + video-clip + timelineCuts) merges exact frames and cleans up on cancel', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const root = workspace(t, { width: 640, height: 360, fps: 30 });
  addPresetScene(root, { skillId: 'hero-title', props: { title: 'ClickVideo v3', subtitle: 'Dual Pipeline', badge: 'Fast' }, durationMs: 1000 });
  const before = writeAsset(root, 'frames', makeFramePng(640, 360, '#0f172a', '#22d3ee'), 'png', 'step');
  const videoPath = resolveProjectAsset(root, 'clips/source.mp4');
  await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=320x180:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', videoPath]);

  const project = readProject(root).project;
  project.tracks.visual.push(
    { id: 'cap', type: 'capture-step', kind: 'click', durationMs: 500, holdMs: 300, frame: { before }, captureStatus: 'ready', ocrStatus: 'skipped', nRect: { x: 0.2, y: 0.3, w: 0.3, h: 0.2 } },
    { id: 'clip', type: 'video-clip', src: 'clips/source.mp4', durationMs: 800 },
  );
  project.director = { ...(project.director || {}), timelineCuts: [{ startMs: 1050, endMs: 1250, reason: 'silence' }] };
  writeProject(root, createProject(project));

  const timeline = buildTimeline(readProject(root).project);
  const expectedCount = Math.ceil((timeline.totalMs / 1000) * 30);
  const output = resolveProjectAsset(root, 'exports/hybrid.mp4');
  const res = await renderVideo(root, { outputPath: output, preset: 'draft', workers: 2 });
  assert.equal(res.pipeline, 'hybrid');
  assert.equal(res.preset, 'draft');
  assert.equal(res.frameCount, expectedCount);
  assert.equal(res.blockedRequests.length, 0);

  const measured = await probeMedia(output);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === 'video').nb_frames), expectedCount);

  // Cancellation preserves previous output and leaves zero temp files
  const previousBytes = readFileSync(output);
  const controller = new AbortController();
  await assert.rejects(
    renderVideo(root, { outputPath: output, audio: false, signal: controller.signal, onProgress: () => controller.abort() }),
    /cancelled/,
  );
  assert.deepEqual(readFileSync(output), previousBytes);
  const exportFiles = readdirSync(resolveProjectAsset(root, 'exports'));
  assert.equal(exportFiles.filter((f) => f.startsWith('.seg_') || f.startsWith('.render_') || f.startsWith('.concat_')).length, 0);
});

test('parallel DOM workers split long code-scene render and produce exact frames', { skip: !hasBrowser || !hasFfmpeg }, async (t) => {
  const root = workspace(t, { width: 640, height: 360, fps: 30 });
  addPresetScene(root, { skillId: 'metric-counter', props: { title: 'Parallel Workers', value: 120, unit: 'fps', series: [20, 45, 80, 120] }, durationMs: 4500 });
  const expectedCount = Math.ceil((buildTimeline(readProject(root).project).totalMs / 1000) * 30);
  const output = resolveProjectAsset(root, 'exports/dom-parallel.mp4');
  const res = await renderVideo(root, { outputPath: output, audio: false, workers: 2 });
  assert.equal(res.pipeline, 'dom-parallel');
  assert.ok(res.segments >= 2);
  assert.equal(res.frameCount, expectedCount);
  const measured = await probeMedia(output);
  assert.equal(Number(measured.streams.find((s) => s.codec_type === 'video').nb_frames), expectedCount);
});
