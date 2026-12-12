#!/usr/bin/env node
/**
 * ClickVideo v4 End-to-End Multi-Style Smoke & Acceptance Render Suite.
 *
 * Drives the actual MCP v4 tool chain (apply_style_preset, add_preset_scene, configure_score,
 * audit_scene_motion, render_transition_strip, audit_project_audio, render_video) to produce
 * 3 real multi-style MP4 acceptance videos + Contact Sheets + Transition Strips + Spectrograms
 * under `.e2e/artifacts/v4/`.
 *
 * Run: node .e2e/v4-motion-smoke.mjs
 */

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { handleMessage } from '../mcp/server.mjs';
import { probeMedia } from '../packages/engine/render/media.mjs';
import { readProject, writeAsset, writeProject } from '../packages/engine/workspace.mjs';

const requireEngine = createRequire(new URL('../packages/engine/package.json', import.meta.url));
const { createCanvas } = requireEngine('@napi-rs/canvas');

const ARTIFACTS = resolve('.e2e/artifacts/v4');
rmSync(ARTIFACTS, { recursive: true, force: true });
mkdirSync(ARTIFACTS, { recursive: true });
const CONFIG_DIR = join(ARTIFACTS, '.config');
mkdirSync(CONFIG_DIR, { recursive: true });

async function mcp(name, args) {
  const res = await handleMessage({ id: Math.random(), method: 'tools/call', params: { name, arguments: { configDir: CONFIG_DIR, ...args } } });
  if (res.error) throw new Error(`MCP ${name} error: ${res.error.message}`);
  if (res.result.isError) throw new Error(`MCP ${name} tool error: ${res.result.content?.[0]?.text}`);
  return JSON.parse(res.result.content[0].text);
}

async function buildSampleA() {
  console.log('\n[Sample A] obsidian-glass + brandOverride + capture-step hybrid...');
  const dir = join(ARTIFACTS, 'sample-a-obsidian');
  await mcp('create_project', { projectPath: dir, title: 'Sample A · Product Launch', aspectRatio: '16:9' });
  await mcp('apply_style_preset', {
    projectPath: dir,
    styleId: 'obsidian-glass',
    brandOverride: { enabled: true, accent: '#7C3AED', secondaryAccent: '#22D3EE', brandName: 'Acme Cloud' },
  });

  // Add a realistic captured UI frame step to verify capture-step + code-scene unified styleSkin
  const mockCanvas = createCanvas(960, 540);
  const g = mockCanvas.getContext('2d');
  g.fillStyle = '#0f172a'; g.fillRect(0, 0, 960, 540);
  g.fillStyle = '#1e293b'; g.fillRect(40, 40, 220, 460); g.fillRect(280, 40, 640, 120); g.fillRect(280, 180, 640, 320);
  g.fillStyle = '#7C3AED'; g.fillRect(320, 82, 180, 36);
  const frameSrc = writeAsset(dir, 'frames', mockCanvas.toBuffer('image/png'), 'png', 'ui');

  const s1 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'hero-title',
    props: { badge: 'LAUNCH 2026', title: 'Acme Cloud v4', subtitle: 'Zero-Copy Realtime Pipeline', variant: 'split-kinetic' },
    durationMs: 2200,
    groundVariant: 'primary',
    energyLevel: 'intro',
  });

  // Insert capture-step between hero and 3D device stage
  const loaded = readProject(dir);
  loaded.project.steps.push({
    id: 'step_ui',
    kind: 'click',
    label: 'Deploy Cluster',
    nx: 0.42,
    ny: 0.19,
    durationMs: 800,
    holdMs: 900,
    viewport: { width: 960, height: 540 },
    frame: { before: frameSrc },
    captureStatus: 'ready',
    ocrStatus: 'skipped',
    transition: { type: 'zoom-through', durationMs: 420, sfx: 'auto' },
  });
  writeProject(dir, loaded.project, { expectedRevision: loaded.project.revision });

  const s3 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'device-3d-stage',
    props: { title: 'Studio 3D Device Rig', subtitle: 'Rounded Extruded Aluminum + Softbox Reflections', variant: 'laptop-orbit' },
    durationMs: 2200,
    groundVariant: 'alt',
    energyLevel: 'lead',
    transition: { type: 'iris', durationMs: 420, sfx: 'auto' },
  });

  await mcp('configure_score', { projectPath: dir, enabled: true, preset: 'obsidian-glass', intensity: 0.72, chapterArc: true });
  const audit = await mcp('audit_scene_motion', { projectPath: dir, sceneId: s1.sceneId, outputDir: ARTIFACTS });
  const strip = await mcp('render_transition_strip', { projectPath: dir, sceneId: s3.sceneId, outputDir: ARTIFACTS });
  const audio = await mcp('audit_project_audio', { projectPath: dir, outputDir: ARTIFACTS });
  const video = await mcp('render_video', { projectPath: dir, outputPath: join(ARTIFACTS, 'sample_a_obsidian.mp4'), preset: 'draft', width: 960, height: 540, fps: 30 });
  const probed = await probeMedia(video.outputPath);
  if (!audit.ok || !audio.ok || !existsSync(strip.stripPath) || Number(probed.streams.find((s) => s.codec_type === 'video')?.nb_frames) !== video.frameCount) {
    throw new Error('Sample A verification failed.');
  }
  console.log(`  ✔ Sample A rendered (${video.frameCount} frames, ${video.pipeline}, audio LUFS ${audio.integratedLufs})`);
}

async function buildSampleB() {
  console.log('\n[Sample B] kinetic-punch 120 BPM promo with ground rotation & kinetic-headline-reel...');
  const dir = join(ARTIFACTS, 'sample-b-kinetic');
  await mcp('create_project', { projectPath: dir, title: 'Sample B · Kinetic Punch', aspectRatio: '16:9' });
  await mcp('apply_style_preset', { projectPath: dir, styleId: 'kinetic-punch' });

  const s1 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'chapter-divider',
    props: { number: '01', title: 'KINETIC ENGINE', subtitle: '120 BPM Beat-Locked Visuals', variant: 'tape-slam' },
    durationMs: 2000,
    groundVariant: 'accent',
    energyLevel: 'lead',
  });
  const s2 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'kinetic-headline-reel',
    props: { kicker: 'SHOWREEL', variant: 'ticker-burst', beats: [{ headline: '60 FPS', sub: 'Hybrid Dual-Pipeline', accent: true }, { headline: '9 STYLES', sub: 'Unified Art Direction' }, { headline: 'ZERO SLOP', sub: 'Automated Motion QA', accent: true }] },
    durationMs: 2600,
    groundVariant: 'alt',
    energyLevel: 'climax',
    transition: { type: 'slats', durationMs: 420, sfx: 'auto' },
  });

  await mcp('configure_score', { projectPath: dir, enabled: true, preset: 'kinetic-punch', bpm: 120, intensity: 0.82 });
  const audit = await mcp('audit_scene_motion', { projectPath: dir, sceneId: s2.sceneId, outputDir: ARTIFACTS });
  const strip = await mcp('render_transition_strip', { projectPath: dir, sceneId: s2.sceneId, outputDir: ARTIFACTS });
  const audio = await mcp('audit_project_audio', { projectPath: dir, outputDir: ARTIFACTS });
  const video = await mcp('render_video', { projectPath: dir, outputPath: join(ARTIFACTS, 'sample_b_kinetic.mp4'), preset: 'draft', width: 960, height: 540, fps: 30 });
  if (!audit.ok || !audio.ok || audio.transitionSfx.noiseWhooshCount !== 0 || !existsSync(strip.stripPath)) {
    throw new Error('Sample B verification failed.');
  }
  console.log(`  ✔ Sample B rendered (${video.frameCount} frames, whoosh=${audio.transitionSfx.noiseWhooshCount}, LUFS ${audio.integratedLufs})`);
}

async function buildSampleC() {
  console.log('\n[Sample C] painted-ink technical explainer (flow-architecture + chart-story + deep-dive half-time score)...');
  const dir = join(ARTIFACTS, 'sample-c-painted');
  await mcp('create_project', { projectPath: dir, title: 'Sample C · Painted Ink Explainer', aspectRatio: '16:9' });
  await mcp('apply_style_preset', { projectPath: dir, styleId: 'painted-ink' });

  const s1 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'flow-architecture',
    props: { title: '先声后画制作链路', schematic: true, steps: [{ title: '脚本埋点', detail: '[cue:id] 语义锚点' }, { title: '合成对齐', detail: '精确毫秒词表' }, { title: '多模态审片', detail: '9格接触表 + 频谱' }] },
    durationMs: 2400,
    groundVariant: 'primary',
    energyLevel: 'deep-dive',
  });
  const s2 = await mcp('add_preset_scene', {
    projectPath: dir,
    skillId: 'chart-story',
    props: { title: '制作效率对比', chartType: 'grouped-bar', unit: 'x', source: 'Internal Workflow', schematic: true, data: [{ label: '剪辑', value: 4.5, compare: 1.0 }, { label: '配乐', value: 6.0, compare: 1.0 }, { label: '审片', value: 5.2, compare: 1.0 }] },
    durationMs: 2400,
    groundVariant: 'contrast',
    energyLevel: 'lead',
    transition: { type: 'ink-wipe', durationMs: 480, sfx: 'auto' },
  });

  await mcp('configure_score', { projectPath: dir, enabled: true, preset: 'painted-ink', intensity: 0.72, chapterArc: true });
  const audit = await mcp('audit_scene_motion', { projectPath: dir, sceneId: s2.sceneId, outputDir: ARTIFACTS });
  const strip = await mcp('render_transition_strip', { projectPath: dir, sceneId: s2.sceneId, outputDir: ARTIFACTS });
  const audio = await mcp('audit_project_audio', { projectPath: dir, outputDir: ARTIFACTS });
  const video = await mcp('render_video', { projectPath: dir, outputPath: join(ARTIFACTS, 'sample_c_painted.mp4'), preset: 'draft', width: 960, height: 540, fps: 30 });
  if (!audit.ok || !audio.ok || !existsSync(strip.stripPath)) {
    throw new Error('Sample C verification failed.');
  }
  console.log(`  ✔ Sample C rendered (${video.frameCount} frames, LUFS ${audio.integratedLufs})`);
}

await buildSampleA();
await buildSampleB();
await buildSampleC();
console.log(`\nAll 3 ClickVideo v4 multi-style acceptance videos & audit artifacts verified in: ${ARTIFACTS}`);
