/**
 * ClickVideo v4 Audio Audit & Spectrogram Generator.
 *
 * Quantifies loudness (LUFS), true peak (dBTP), NaN/clipping counts, voice-to-BGM SNR,
 * per-section RMS energy contrast (lead vs deep-dive), transition SFX density, and
 * generates an annotated FFmpeg showspectrumpic PNG for multimodal AI Agent review.
 */

import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { buildTimeline } from '../../core/motion-engine.js';
import { atomicWrite, readProject, resolveProjectAsset } from '../workspace.mjs';
import { defaultFfmpegBinary, runMediaCommand } from './media.mjs';
import { mixProjectAudio } from './audio-mixer.mjs';
import { measureStereoRmsDb, resolveSceneEnergyLevels } from './score-engine.mjs';

const requireEngine = createRequire(new URL('../package.json', import.meta.url));
const { createCanvas, loadImage } = requireEngine('@napi-rs/canvas');

function monoRmsDb(samples, startSample = 0, endSample = samples.length) {
  const s0 = Math.max(0, Math.floor(startSample));
  const s1 = Math.min(samples.length, Math.floor(endSample));
  if (s1 <= s0) return -96;
  let sum = 0;
  let count = 0;
  for (let i = s0; i < s1; i += 1) {
    sum += samples[i] * samples[i];
    count += 1;
  }
  const rms = Math.sqrt(sum / Math.max(1, count));
  return rms > 1e-6 ? 20 * Math.log10(rms) : -96;
}

async function measureLoudnessViaFfmpeg(wavPath, options = {}) {
  try {
    const ffmpeg = options.ffmpeg || defaultFfmpegBinary();
    const { stderr } = await runMediaCommand(
      ffmpeg,
      ['-hide_banner', '-i', wavPath, '-vn', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'],
      { ...options, timeoutMs: 30000 },
    );
    const match = /\{\s*"input_i"[\s\S]*?\}/g.exec(stderr);
    if (!match) return null;
    const parsed = JSON.parse(match[0]);
    const lufs = Number(parsed.input_i);
    const tp = Number(parsed.input_tp);
    if (!Number.isFinite(lufs)) return null;
    return { integratedLufs: Math.round(lufs * 10) / 10, truePeakDbtp: Number.isFinite(tp) ? Math.round(tp * 10) / 10 : null };
  } catch {
    return null;
  }
}

async function renderAnnotatedSpectrogram(wavPath, { timeline, energyLevels, metrics, outputPath, ffmpeg, signal }) {
  const rawSpecPath = `${outputPath}.raw.png`;
  try {
    await runMediaCommand(
      ffmpeg,
      [
        '-v', 'error', '-y', '-i', wavPath,
        '-lavfi', 'showspectrumpic=s=1280x420:legend=1:scale=log:color=magma',
        rawSpecPath,
      ],
      { signal, timeoutMs: 30000 },
    );
    const img = await loadImage(rawSpecPath);
    const w = img.width || 1280;
    const h = (img.height || 420) + 52;
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);

    // Header
    ctx.fillStyle = '#141b29';
    ctx.fillRect(0, 0, w, 52);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillText(
      `AUDIO AUDIT SPECTROGRAM · LUFS ${metrics.integratedLufs ?? 'N/A'} · PEAK ${metrics.truePeakDbtp} dBTP · SNR ${metrics.voiceToBgmSnrDb ?? 'N/A'} dB`,
      16,
      32,
    );
    ctx.drawImage(img, 0, 52);

    // Overlay scene cut lines & chapter energy badges (approximate ffmpeg legend margin ~120px left/right)
    const plotLeft = Math.round(w * 0.085);
    const plotRight = Math.round(w * 0.905);
    const plotW = Math.max(10, plotRight - plotLeft);
    const totalMs = Math.max(1, metrics.durationMs || timeline.totalMs || 1);

    for (let i = 0; i < timeline.scenes.length; i += 1) {
      const s = timeline.scenes[i];
      const x = plotLeft + (s.startMs / totalMs) * plotW;
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.72)';
      ctx.lineWidth = i === 0 ? 1 : 2;
      ctx.setLineDash(i === 0 ? [] : [6, 4]);
      ctx.beginPath();
      ctx.moveTo(x, 56);
      ctx.lineTo(x, h - 24);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = `${s.id} (${energyLevels[i] || 'lead'})`;
      ctx.fillStyle = 'rgba(9, 13, 22, 0.82)';
      ctx.fillRect(x + 4, 58, Math.min(180, tag.length * 7.2 + 12), 22);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(tag.slice(0, 24), x + 9, 73);
    }

    const bytes = canvas.toBuffer('image/png');
    atomicWrite(outputPath, bytes);
    return { spectrogramPath: outputPath, spectrogramBytes: bytes };
  } catch {
    return { spectrogramPath: null, spectrogramBytes: null };
  } finally {
    try { if (existsSync(rawSpecPath)) unlinkSync(rawSpecPath); } catch {}
  }
}

/**
 * Mixes and quantifies project audio quality + generates an annotated spectrogram PNG.
 */
export async function auditProjectAudio(projectPath, options = {}) {
  const loaded = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const { project, projectDir } = loaded;
  const timeline = buildTimeline(project);
  const ffmpeg = options.ffmpeg || defaultFfmpegBinary();

  const mix = await mixProjectAudio(loaded, {
    ...options,
    includeSamples: true,
    includeAuditStems: true,
  });

  const stereo = mix.samples || new Float32Array(0);
  const voice = mix.voiceSamples || new Float32Array(0);
  const bgm = mix.bgmSamples || new Float32Array(0);
  const sr = mix.sampleRate || 48000;

  let nanSamples = 0;
  let clippedSamples = 0;
  let peak = 0;
  for (let i = 0; i < stereo.length; i += 1) {
    const s = stereo[i];
    if (!Number.isFinite(s)) { nanSamples += 1; continue; }
    const a = Math.abs(s);
    if (a > peak) peak = a;
    if (a >= 0.999) clippedSamples += 1;
  }

  const approxRmsDb = Math.round(measureStereoRmsDb(stereo) * 10) / 10;
  const ffLoud = await measureLoudnessViaFfmpeg(mix.outputPath, { ffmpeg, signal: options.signal });
  const integratedLufs = ffLoud?.integratedLufs ?? approxRmsDb;
  const truePeakDbtp = ffLoud?.truePeakDbtp ?? (peak > 1e-6 ? Math.round(20 * Math.log10(peak) * 10) / 10 : -96);

  const hasVoice = mix.normalizedVoices > 0;
  const voiceRmsDb = hasVoice ? Math.round(monoRmsDb(voice) * 10) / 10 : null;
  const bgmRmsDb = bgm.length ? Math.round(measureStereoRmsDb(bgm) * 10) / 10 : null;
  const voiceToBgmSnrDb = (hasVoice && voiceRmsDb !== null && bgmRmsDb !== null && bgmRmsDb > -90)
    ? Math.round((voiceRmsDb - bgmRmsDb) * 10) / 10
    : null;

  const energyLevels = resolveSceneEnergyLevels(timeline, project.tracks.audio.score?.chapterArc !== false);
  const sections = timeline.scenes.map((scene, i) => {
    const s0 = Math.round((scene.startMs / 1000) * sr);
    const s1 = Math.round((scene.endMs / 1000) * sr);
    return {
      sceneId: scene.id,
      energyLevel: energyLevels[i] || 'lead',
      startMs: Math.round(scene.startMs),
      endMs: Math.round(scene.endMs),
      bgmRmsDb: bgm.length ? Math.round(measureStereoRmsDb(bgm, s0, s1) * 10) / 10 : null,
      voiceRmsDb: hasVoice ? Math.round(monoRmsDb(voice, s0, s1) * 10) / 10 : null,
      mixRmsDb: Math.round(measureStereoRmsDb(stereo, s0, s1) * 10) / 10,
    };
  });

  const trStats = mix.transitionSfxStats || {
    totalCuts: Math.max(0, timeline.scenes.length - 1),
    cutsWithSfx: 0,
    silentCuts: Math.max(0, timeline.scenes.length - 1),
    noiseWhooshCount: 0,
    impactCount: 0,
    consecutiveRepeats: 0,
  };

  const errors = [];
  const warnings = [];

  if (nanSamples > 0) errors.push({ code: 'nan-samples', message: `Detected ${nanSamples} NaN sample(s) in audio mix.` });
  if (clippedSamples > 0 || truePeakDbtp > -0.5) {
    errors.push({ code: 'clipping', message: `Audio true peak (${truePeakDbtp} dBTP) or clipped samples (${clippedSamples}) exceed -0.5 dBTP ceiling.` });
  }
  if (integratedLufs > -90 && (integratedLufs < -18 || integratedLufs > -11)) {
    warnings.push({ code: 'lufs-out-of-range', message: `Integrated loudness ${integratedLufs} LUFS is outside broadcast target [-16, -12] LUFS.` });
  }
  if (voiceToBgmSnrDb !== null && voiceToBgmSnrDb < 7.0) {
    warnings.push({ code: 'low-voice-snr', message: `Voice-to-BGM SNR is ${voiceToBgmSnrDb} dB (< 7.0 dB). Lower baseVolume or deepen duckingDb.` });
  }
  if (trStats.noiseWhooshCount > 2) {
    warnings.push({ code: 'excessive-noise-whoosh', message: `Detected ${trStats.noiseWhooshCount} white-noise whoosh transitions (> 2). Switch to musical-restrained in-key SFX.` });
  }
  if (trStats.totalCuts >= 4 && trStats.cutsWithSfx / trStats.totalCuts > 0.72) {
    warnings.push({ code: 'dense-transition-sfx', message: `${trStats.cutsWithSfx}/${trStats.totalCuts} cuts have SFX (> 72%). Leave ~40-50% of ordinary cuts silent.` });
  }

  // Check lead vs deep-dive dynamic contrast
  const leadSecs = sections.filter((s) => s.energyLevel === 'lead' && s.bgmRmsDb !== null && s.bgmRmsDb > -80);
  const deepSecs = sections.filter((s) => s.energyLevel === 'deep-dive' && s.bgmRmsDb !== null && s.bgmRmsDb > -80);
  if (leadSecs.length && deepSecs.length) {
    const avgLead = leadSecs.reduce((sum, s) => sum + s.bgmRmsDb, 0) / leadSecs.length;
    const avgDeep = deepSecs.reduce((sum, s) => sum + s.bgmRmsDb, 0) / deepSecs.length;
    if (avgLead - avgDeep < 2.5) {
      warnings.push({
        code: 'flat-chapter-dynamics',
        message: `Lead (${avgLead.toFixed(1)} dB) vs deep-dive (${avgDeep.toFixed(1)} dB) BGM difference is ${(avgLead - avgDeep).toFixed(1)} dB (< 2.5 dB).`,
      });
    }
  }

  const outDir = options.outputDir || resolveProjectAsset(projectDir, 'exports');
  mkdirSync(outDir, { recursive: true });
  const specFile = join(outDir, `audit_spectrogram_${randomUUID().slice(0, 8)}.png`);
  const spec = options.spectrogram === false
    ? { spectrogramPath: null, spectrogramBytes: null }
    : await renderAnnotatedSpectrogram(mix.outputPath, {
      timeline,
      energyLevels,
      metrics: { durationMs: mix.durationMs, integratedLufs, truePeakDbtp, voiceToBgmSnrDb },
      outputPath: specFile,
      ffmpeg,
      signal: options.signal,
    });

  return {
    ok: errors.length === 0,
    durationMs: mix.durationMs,
    audioPath: mix.outputPath,
    integratedLufs,
    truePeakDbtp,
    nanSamples,
    clippedSamples,
    voiceRmsDb,
    bgmRmsDb,
    voiceToBgmSnrDb,
    beatGrid: mix.beatGrid,
    score: mix.score,
    transitionSfx: trStats,
    sections,
    errors,
    warnings,
    spectrogramPath: spec.spectrogramPath,
    spectrogramBytes: spec.spectrogramBytes,
    mimeType: spec.spectrogramBytes ? 'image/png' : null,
  };
}
