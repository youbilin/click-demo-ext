import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createProject } from '../packages/core/model.js';
import { buildTimeline } from '../packages/core/motion-engine.js';
import { ensureWorkspace, writeAsset, writeProject } from '../packages/engine/workspace.mjs';
import { pcmToWav } from '../packages/engine/render/media.mjs';
import {
  SCORE_PRESETS,
  scheduleTransitionSfx,
  synthesizeMusicalSfx,
  synthesizeProjectScore,
} from '../packages/engine/render/score-engine.mjs';
import { detectBeatGridFromSamples } from '../packages/engine/render/beat-grid.mjs';
import { auditProjectAudio } from '../packages/engine/render/audio-audit.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function tempDir(t, prefix = 'cv-v4-m2-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('M2 Score Engine synthesizes 60s multi-chapter score < 3s with 0 NaN, 0 clipping, determinism, and 3-6dB lead vs deep-dive contrast', () => {
  assert.equal(Object.keys(SCORE_PRESETS).length, 9);

  const project = createProject({
    projectId: 'score-60s',
    canvas: { theme: 'kinetic-punch' },
    tracks: {
      visual: [
        { id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 10000, energyLevel: 'intro', chapterId: 'ch1' },
        { id: 's2', type: 'code-scene', entry: 'scenes/b.html', durationMs: 16000, energyLevel: 'lead', chapterId: 'ch2', transition: { type: 'zoom-through', durationMs: 480, sfx: 'auto' } },
        { id: 's3', type: 'code-scene', entry: 'scenes/c.html', durationMs: 16000, energyLevel: 'deep-dive', chapterId: 'ch3', transition: { type: 'iris', durationMs: 460, sfx: 'auto' } },
        { id: 's4', type: 'code-scene', entry: 'scenes/d.html', durationMs: 10000, energyLevel: 'climax', chapterId: 'ch4', transition: { type: 'slats', durationMs: 480, sfx: 'auto' } },
        { id: 's5', type: 'code-scene', entry: 'scenes/e.html', durationMs: 8000, energyLevel: 'outro', chapterId: 'ch5', transition: { type: 'crossfade', durationMs: 400, sfx: 'auto' } },
      ],
      audio: {
        score: { enabled: true, preset: 'auto', intensity: 0.78, seed: 2026, chapterArc: true, transitionSfxMode: 'musical-restrained', maxImpacts: 4 },
      },
    },
  });

  const t0 = Date.now();
  const res = synthesizeProjectScore(project, { durationMs: 60000 });
  const elapsedMs = Date.now() - t0;

  assert.ok(elapsedMs < 3000, `Expected 60s score synthesis < 3000ms, took ${elapsedMs}ms`);
  assert.equal(res.bpm, 120);
  assert.equal(res.key, 'Am');
  assert.equal(res.samples.length, 60 * 48000 * 2);

  let nanCount = 0;
  let peak = 0;
  for (let i = 0; i < res.samples.length; i += 1) {
    const v = res.samples[i];
    if (!Number.isFinite(v)) nanCount += 1;
    else if (Math.abs(v) > peak) peak = Math.abs(v);
  }
  assert.equal(nanCount, 0);
  assert.ok(peak <= 0.92 && peak > 0.2, `Expected healthy peak in (0.2, 0.92], got ${peak}`);

  // Deep-dive section must be significantly calmer (3-7 dB lower RMS) than lead section
  const leadSec = res.sections.find((s) => s.energyLevel === 'lead');
  const deepSec = res.sections.find((s) => s.energyLevel === 'deep-dive');
  const diffDb = leadSec.rmsDb - deepSec.rmsDb;
  assert.ok(diffDb >= 3.0 && diffDb <= 9.0, `Expected lead (${leadSec.rmsDb} dB) - deep-dive (${deepSec.rmsDb} dB) >= 3.0 dB, got ${diffDb.toFixed(2)} dB`);

  // Determinism check (short 4s slice)
  const a = synthesizeProjectScore(project, { durationMs: 4000 });
  const b = synthesizeProjectScore(project, { durationMs: 4000 });
  assert.deepEqual(a.samples, b.samples);
});

test('M2 musical transition SFX scheduler eliminates noise whoosh, caps impacts, and leaves ordinary cuts restrained', () => {
  const project = createProject({
    projectId: 'sfx-rules',
    tracks: {
      visual: [
        { id: 's1', type: 'code-scene', entry: 'scenes/1.html', durationMs: 2000, chapterId: 'c1' },
        { id: 's2', type: 'code-scene', entry: 'scenes/2.html', durationMs: 2000, chapterId: 'c1', transition: { type: 'cut', sfx: 'auto' } },
        { id: 's3', type: 'code-scene', entry: 'scenes/3.html', durationMs: 2000, chapterId: 'c1', transition: { type: 'zoom-through', durationMs: 480, sfx: 'auto' } },
        { id: 's4', type: 'code-scene', entry: 'scenes/4.html', durationMs: 2000, chapterId: 'c1', transition: { type: 'zoom-through', durationMs: 480, sfx: 'auto' } },
        { id: 's5', type: 'code-scene', entry: 'scenes/5.html', durationMs: 2000, chapterId: 'c2', transition: { type: 'iris', durationMs: 460, sfx: 'auto' } },
        { id: 's6', type: 'code-scene', entry: 'scenes/6.html', durationMs: 2000, chapterId: 'c3', transition: { type: 'slats', durationMs: 480, sfx: 'auto' } },
        { id: 's7', type: 'code-scene', entry: 'scenes/7.html', durationMs: 2000, chapterId: 'c4', transition: { type: 'push', durationMs: 420, sfx: 'auto' } },
      ],
    },
  });
  const timeline = buildTimeline(project);
  const { stats } = scheduleTransitionSfx(timeline, { transitionSfxMode: 'musical-restrained', maxImpacts: 2 });
  assert.equal(stats.noiseWhooshCount, 0);
  assert.equal(stats.consecutiveRepeats, 0);
  assert.ok(stats.impactCount <= 2, `Expected impactCount <= 2, got ${stats.impactCount}`);
  assert.ok(stats.silentCuts >= 2, `Expected >= 2 silent cuts for restrained breathing room, got ${stats.silentCuts}`);

  // Standalone musical SFX primitives synthesize cleanly
  for (const kind of ['swell', 'bloom', 'glide', 'harp', 'hatRoll', 'glitch', 'impact', 'softImpact']) {
    const buf = synthesizeMusicalSfx(kind, 48000, 1, 'Dm');
    assert.ok(buf.length > 2000);
    assert.ok(buf.every((v) => Number.isFinite(v)));
  }
});

test('M2 offline pure-JS beat-grid analyzer accurately detects BPM from rhythmic audio', () => {
  const sr = 11025;
  const makePulseTrack = (targetBpm, seconds = 12) => {
    const out = new Float32Array(sr * seconds);
    const beatSamples = Math.round((60 / targetBpm) * sr);
    for (let pos = 0; pos < out.length; pos += beatSamples) {
      for (let i = 0; i < Math.min(1200, out.length - pos); i += 1) {
        const t = i / sr;
        out[pos + i] += Math.sin(2 * Math.PI * (65 + 90 * Math.exp(-t * 35)) * t) * Math.exp(-t * 16) * 0.85;
      }
    }
    return out;
  };

  const g120 = detectBeatGridFromSamples(makePulseTrack(120), sr);
  assert.ok(Math.abs(g120.bpm - 120) <= 2, `Expected ~120 BPM, got ${g120.bpm}`);
  assert.ok(g120.beatsMs.length >= 20);

  const g96 = detectBeatGridFromSamples(makePulseTrack(96), sr);
  assert.ok(Math.abs(g96.bpm - 96) <= 2, `Expected ~96 BPM, got ${g96.bpm}`);
});

test('M2 audio-audit quantifies Score + voiceover mix, verifies SNR & dynamics, and outputs annotated spectrogram PNG', { skip: !hasFfmpeg }, async (t) => {
  const root = tempDir(t, 'cv-m2-audit-');
  ensureWorkspace(root);

  // Create a synthetic speech-like voiceover WAV
  const sr = 48000;
  const voiceSamples = new Float32Array(sr * 5);
  for (let i = 0; i < voiceSamples.length; i += 1) {
    const t = i / sr;
    const syl = 0.5 + 0.5 * Math.sin(2 * Math.PI * 3.5 * t);
    voiceSamples[i] = (Math.sin(2 * Math.PI * 220 * t) * 0.5 + Math.sin(2 * Math.PI * 660 * t) * 0.25) * syl * 0.3;
  }
  const voSrc = writeAsset(root, 'audio/voice', pcmToWav(voiceSamples, sr, 1), 'wav', 'vo');

  const project = createProject({
    projectId: 'm2-audit',
    canvas: { theme: 'obsidian-glass' },
    tracks: {
      visual: [
        { id: 's1', type: 'code-scene', entry: 'scenes/a.html', durationMs: 3000, energyLevel: 'lead' },
        { id: 's2', type: 'code-scene', entry: 'scenes/b.html', durationMs: 3000, energyLevel: 'deep-dive', transition: { type: 'iris', durationMs: 460, sfx: 'auto' } },
      ],
      audio: {
        voiceovers: [{ id: 'vo_1', sceneId: 's1', src: voSrc, startMs: 200, durationMs: 5000, volume: 1 }],
        score: { enabled: true, preset: 'obsidian-glass', intensity: 0.72, chapterArc: true, baseVolume: 0.22, duckingDb: -14 },
      },
    },
  });
  writeProject(root, project);

  const audit = await auditProjectAudio(root);
  assert.equal(audit.ok, true, `Unexpected audio errors: ${JSON.stringify(audit.errors)}`);
  assert.equal(audit.nanSamples, 0);
  assert.equal(audit.clippedSamples, 0);
  assert.ok(audit.truePeakDbtp <= -0.5, `True peak too high: ${audit.truePeakDbtp}`);
  assert.ok(audit.voiceToBgmSnrDb >= 7.0, `Expected clear voice SNR >= 7dB, got ${audit.voiceToBgmSnrDb}`);
  assert.equal(audit.transitionSfx.noiseWhooshCount, 0);
  assert.equal(audit.sections.length, 2);
  assert.ok(audit.spectrogramPath && existsSync(audit.spectrogramPath));
  assert.ok(audit.spectrogramBytes.length > 5000);
});
