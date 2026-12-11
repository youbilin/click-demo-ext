#!/usr/bin/env node
/**
 * Render pipeline benchmark: compares legacy single-Chromium libx264 pipeline
 * against v3 Unified Dual-Pipeline (Skia Fast Track + parallel DOM + HW encoder).
 *
 * Run: node scripts/bench-render.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createProject } from '../packages/core/model.js';
import { ensureWorkspace, readProject, writeAsset, writeProject, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { addPresetScene } from '../packages/engine/scenes.mjs';
import { renderVideo } from '../packages/engine/render/stage-composer.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';

const { createCanvas } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');

function makeFrame(width, height, bg, fg, label) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = fg;
  ctx.fillRect(Math.round(width * 0.1), Math.round(height * 0.18), Math.round(width * 0.8), Math.round(height * 0.64));
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 42px sans-serif';
  ctx.fillText(label, Math.round(width * 0.15), Math.round(height * 0.45));
  return canvas.toBuffer('image/png');
}

const root = mkdtempSync(join(tmpdir(), 'clickvideo-bench-'));
try {
  ensureWorkspace(root);
  const width = 1280, height = 720, fps = 30;
  writeProject(root, createProject({ projectId: 'bench', canvas: { width, height, fps } }));
  addPresetScene(root, { skillId: 'hero-title', props: { title: 'ClickVideo v3', subtitle: 'Dual Pipeline Benchmark', badge: 'M1' }, durationMs: 2500 });
  const project = readProject(root).project;
  for (let i = 0; i < 4; i += 1) {
    const before = writeAsset(root, 'frames', makeFrame(width, height, '#0f172a', i % 2 ? '#1e293b' : '#172554', `Step ${i + 1}`), 'png', `step${i}`);
    project.tracks.visual.push({
      id: `step_${i}`,
      type: 'capture-step',
      kind: 'click',
      durationMs: 1000,
      holdMs: 800,
      frame: { before },
      captureStatus: 'ready',
      ocrStatus: 'skipped',
      nRect: { x: 0.2 + i * 0.12, y: 0.35, w: 0.25, h: 0.18 },
    });
  }
  const voice = writeAsset(root, 'audio/voice', pcmToWav(Float32Array.from({ length: 48000 * 6 }, (_, i) => Math.sin(i * 0.05) * 0.08)), 'wav', 'voice');
  project.tracks.audio.voiceovers.push({ id: 'v1', sceneId: 'step_0', startMs: 0, durationMs: 6000, src: voice });
  project.tracks.captions.push({
    id: 'c1',
    startMs: 2500,
    endMs: 5500,
    text: '双管线极速渲染基准测试',
    words: [
      { word: '双管线', startMs: 2500, endMs: 3500 },
      { word: '极速渲染', startMs: 3500, endMs: 4500, emphasis: true },
      { word: '基准测试', startMs: 4500, endMs: 5500 },
    ],
  });
  writeProject(root, createProject(project));

  console.log('Running legacy single-Chromium libx264 baseline...');
  const legacy = await renderVideo(root, {
    outputPath: resolveProjectAsset(root, 'exports/legacy.mp4'),
    pipeline: 'chromium',
    encoder: 'libx264',
    preset: 'master',
  });
  console.log(`Legacy: ${(legacy.elapsedMs / 1000).toFixed(2)}s (${(legacy.frameCount / (legacy.elapsedMs / 1000)).toFixed(1)} fps, ${legacy.frameCount} frames)`);

  console.log('Running v3 Unified Dual-Pipeline (auto encoder)...');
  const dual = await renderVideo(root, {
    outputPath: resolveProjectAsset(root, 'exports/dual.mp4'),
    pipeline: 'auto',
    encoder: 'auto',
    preset: 'master',
  });
  console.log(`v3 Dual: ${(dual.elapsedMs / 1000).toFixed(2)}s (${(dual.frameCount / (dual.elapsedMs / 1000)).toFixed(1)} fps, pipeline=${dual.pipeline}, encoder=${dual.encoder}, segments=${dual.segments})`);
  console.log(`Speedup: ${(legacy.elapsedMs / Math.max(1, dual.elapsedMs)).toFixed(2)}x`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
