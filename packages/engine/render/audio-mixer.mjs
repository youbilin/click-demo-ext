import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { buildTimeline } from '../../core/motion-engine.js';
import { cutPcm } from '../../core/time-edits.js';
import { atomicWrite, readProject, resolveProjectAsset, writeAsset } from '../workspace.mjs';
import { decodeAudio, pcmToWav, probeMedia, runMediaCommand } from './media.mjs';
import { synthesizeMusicalSfx, synthesizeProjectScore } from './score-engine.mjs';

const MUSICAL_SFX_KINDS = new Set(['swell', 'bloom', 'glide', 'harp', 'hatRoll', 'glitch', 'impact', 'softImpact']);

function sourceFile(projectDir, src, cleanup) {
  if (typeof src !== 'string') throw new Error('Audio source is missing.');
  if (!src.startsWith('data:')) return resolveProjectAsset(projectDir, src);
  const match = /^data:audio\/[a-z0-9.+-]+;base64,([\s\S]+)$/i.exec(src);
  if (!match) throw new Error('Unsupported inline audio.');
  const file = resolveProjectAsset(projectDir, `audio/voice/.inline_${randomUUID()}.media`);
  atomicWrite(file, Buffer.from(match[1], 'base64')); cleanup.push(file); return file;
}
function floatSamples(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = new Float32Array(bytes.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = view.getFloat32(i * 4, true); return out;
}

export async function normalizedVoice(file, projectDir, options = {}) {
  const key = createHash('sha256').update(readFileSync(file)).update('loudnorm:-14:-1:11:48000:v1').digest('hex');
  const cache = resolveProjectAsset(projectDir, `audio/voice/norm_${key}.wav`);
  if (existsSync(cache)) return { ...await decodeAudio(cache, options), cacheHit: true };
  const { stderr } = await runMediaCommand(options.ffmpeg || 'ffmpeg', ['-hide_banner', '-i', file, '-vn', '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'], options);
  const match = /\{\s*"input_i"[\s\S]*?\}/g.exec(stderr);
  if (!match) throw new Error('FFmpeg did not report voice loudness.');
  const measured = JSON.parse(match[0]);
  if (!Number.isFinite(Number(measured.input_i))) return { ...await decodeAudio(file, options), silent: true };
  const filter = `loudnorm=I=-14:TP=-1:LRA=11:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`;
  const { stdout } = await runMediaCommand(options.ffmpeg || 'ffmpeg', ['-v', 'error', '-i', file, '-vn', '-af', filter, '-ar', '48000', '-ac', '1', '-f', 'f32le', 'pipe:1'], options);
  const samples = floatSamples(stdout);
  atomicWrite(cache, pcmToWav(samples));
  return { samples, sampleRate: 48000, channels: 1, durationMs: samples.length / 48, cacheHit: false };
}

/** Fixed noise seed and the same typing schedule used by the visual renderer. */
export function synthesizeSfx(kind, sampleRate = 48000, seed = 1, key = 'Dm') {
  if (MUSICAL_SFX_KINDS.has(kind)) {
    return synthesizeMusicalSfx(kind, sampleRate, seed, key);
  }
  const durationMs = kind === 'soft-whoosh' ? 240 : kind === 'whoosh' ? 190 : kind === 'subtle-pop' ? 68 : kind === 'typing' ? 28 : 42;
  const samples = new Float32Array(Math.round(sampleRate * durationMs / 1000));
  let random = seed | 0, smoothed = 0, band = 0;
  for (let i = 0; i < samples.length; i++) {
    random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
    const noise = (random >>> 0) / 2147483648 - 1, t = i / sampleRate, p = i / samples.length;
    smoothed = smoothed * 0.87 + noise * 0.13;
    if (kind === 'soft-whoosh') {
      band = band * 0.92 + smoothed * 0.08;
      const env = Math.sin(Math.PI * p) ** 1.8;
      const shimmer = Math.sin(2 * Math.PI * (220 + 260 * p) * t) * 0.04;
      samples[i] = (band * 0.55 + shimmer) * env;
    } else if (kind === 'subtle-pop') {
      const freq = 340 + 460 * Math.exp(-p * 6);
      const env = Math.sin(Math.min(1, p * 8) * Math.PI * 0.5) * Math.exp(-p * 7.5);
      samples[i] = (Math.sin(2 * Math.PI * freq * t) * 0.24 + smoothed * 0.05) * env;
    } else {
      samples[i] = kind === 'whoosh' ? smoothed * Math.sin(Math.PI * p) ** 2 * 0.5
        : (noise * 0.13 + Math.sin(2 * Math.PI * (kind === 'typing' ? 1450 : 900) * t) * 0.16) * Math.exp(-p * 9);
    }
  }
  return samples;
}

export function sfxEvents(timeline, config = [], { skipTransitionSfx = false } = {}) {
  const setting = config.find((item) => item.type === 'generated' || item.generated === true) || {};
  if (setting.enabled === false) return [];
  const events = [];
  for (let i = 0; i < timeline.scenes.length; i++) {
    const scene = timeline.scenes[i];
    if (!skipTransitionSfx && i > 0 && setting.transition !== false) {
      const tr = scene.sceneTransition;
      if (tr && tr.sfx !== 'none' && (tr.type !== 'cut' || tr.sfx !== 'none')) {
        const kind = tr.sfx && tr.sfx !== 'auto'
          ? tr.sfx
          : (tr.type === 'iris' ? 'bloom'
            : tr.type === 'zoom-through' ? 'glide'
            : tr.type === 'slats' ? 'harp'
            : tr.type === 'glitch-cut' ? 'glitch'
            : 'soft-whoosh');
        if (tr.type !== 'cut' || tr.sfx !== 'auto') {
          events.push({ kind, timeMs: scene.startMs, volume: setting.transitionVolume ?? 0.26 });
        }
      }
    }
    if (scene.type !== 'capture-step') continue;
    if (setting.click !== false && !['result', 'overview', 'pan'].includes(scene.kind)) events.push({ kind: 'click', timeMs: scene.startMs + scene.durationMs * 0.78, volume: setting.clickVolume ?? 0.35 });
    if (setting.typing !== false) for (const time of scene.typingSchedule?.sfxTimes || []) events.push({ kind: 'typing', timeMs: scene.startMs + time, volume: setting.typingVolume ?? 0.24 });
    if (setting.whoosh !== false && timeline.cameraTrack.some((block) => block.startMs === scene.startMs && !['lock', 'overview'].includes(block.action))) events.push({ kind: 'whoosh', timeMs: scene.startMs, volume: setting.whooshVolume ?? 0.25 });
  }
  return events;
}

export function duckingEnvelope(voice, sampleRate = 48000, { duckingDb = -14, attackMs = 45, releaseMs = 260 } = {}) {
  const window = Math.max(1, Math.round(sampleRate * 0.02)), blocks = Math.ceil(voice.length / window), envelope = new Float32Array(blocks);
  const floor = 10 ** (duckingDb / 20), attack = 1 - Math.exp(-20 / attackMs), release = 1 - Math.exp(-20 / releaseMs);
  let gain = 1;
  for (let block = 0; block < blocks; block++) {
    let power = 0; const end = Math.min(voice.length, (block + 1) * window);
    for (let i = block * window; i < end; i++) power += voice[i] ** 2;
    const active = Math.sqrt(power / Math.max(1, end - block * window)) > 10 ** (-42 / 20);
    const target = active ? floor : 1; gain += (target - gain) * (target < gain ? attack : release); envelope[block] = gain;
  }
  return { values: envelope, stride: window };
}
const gainAt = (envelope, index) => {
  const p = index / envelope.stride, a = Math.min(envelope.values.length - 1, Math.floor(p)), b = Math.min(a + 1, envelope.values.length - 1);
  return envelope.values[a] + (envelope.values[b] - envelope.values[a]) * (p - Math.floor(p));
};

/**
 * Resolves safe non-overlapping voiceover placement honoring scene J-cut (audioLeadMs)
 * and L-cut (audioTailMs) without letting adjacent voiceover waveforms collide.
 */
export function resolveVoiceoverPlacements(voiceovers = [], timeline) {
  const scenesById = new Map((timeline?.scenes || []).map((s) => [s.id, s]));
  const items = voiceovers
    .filter((clip) => !clip.muted)
    .map((clip, index) => {
      const scene = clip.sceneId ? scenesById.get(clip.sceneId) : null;
      const explicitLead = Math.max(0, Math.min(600, Number(clip.audioLeadMs ?? scene?.audioLeadMs ?? 0) || 0));
      const explicitTail = Math.max(0, Math.min(600, Number(clip.audioTailMs ?? scene?.audioTailMs ?? 0) || 0));
      let startMs = Math.max(0, Number(clip.startMs) || 0);
      // Apply J-cut only when clip.startMs sits at or after scene.startMs (not already pre-shifted by alignProjectVoiceovers)
      if (scene && explicitLead > 0 && startMs >= scene.startMs) {
        startMs = Math.max(0, startMs - explicitLead);
      }
      const durationMs = Math.max(0, Number(clip.durationMs) || 0);
      return { clip, index, startMs, durationMs, audioLeadMs: explicitLead, audioTailMs: explicitTail };
    })
    .sort((a, b) => a.startMs - b.startMs || a.index - b.index);

  // Guard against adjacent voiceover waveform collision (preserve >= 40ms separation)
  let prevEnd = -Infinity;
  for (const item of items) {
    if (prevEnd > 0 && item.startMs < prevEnd + 40) {
      item.startMs = prevEnd + 40;
    }
    prevEnd = item.startMs + item.durationMs;
  }
  return items;
}

export async function mixProjectAudio(projectPath, { outputPath, durationMs, ...options } = {}) {
  const { project, projectDir } = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const timeline = buildTimeline(project), sampleRate = 48000;
  const placements = resolveVoiceoverPlacements(project.tracks.audio.voiceovers, timeline);
  const voiceEnd = placements.reduce((end, item) => Math.max(end, item.startMs + item.durationMs), 0);
  const totalMs = timeline.cuts.length ? Math.max(timeline.sourceTotalMs, voiceEnd) : durationMs ?? Math.max(timeline.totalMs, voiceEnd);
  if (!(totalMs > 0) || totalMs > 30 * 60 * 1000) throw new Error('Audio mix duration must be between 0 and 30 minutes.');
  const count = Math.ceil(totalMs * 48), voice = new Float32Array(count), cleanup = [];
  let stereo = new Float32Array(count * 2);
  let bgmStem = options.includeAuditStems ? new Float32Array(count * 2) : null;
  let normalizedCount = 0, peak = 0;
  let scoreResult = null;
  let beatGrid = null;
  let transitionSfxStats = null;
  try {
    for (const item of placements) {
      const clip = item.clip;
      const file = sourceFile(projectDir, clip.src, cleanup), decoded = await normalizedVoice(file, projectDir, options);
      normalizedCount++;
      const start = Math.round(item.startMs * 48), trim = Math.round((clip.trimStartMs || 0) * 48), volume = Math.min(4, Math.max(0, clip.volume ?? 1));
      const end = Math.min(decoded.samples.length, trim + Math.round((clip.durationMs ?? decoded.durationMs) * 48));
      for (let i = trim; i < end && start + i - trim < count; i++) if (start + i - trim >= 0) voice[start + i - trim] += decoded.samples[i] * volume;
    }
    for (let i = 0; i < count; i++) stereo[i * 2] = stereo[i * 2 + 1] = voice[i];

    const hasActiveManualBgm = (project.tracks.audio.bgm || []).some((b) => !b.muted && b.src);
    const scoreCfg = project.tracks.audio.score;
    const useScoreEngine = Boolean(scoreCfg?.enabled && (!hasActiveManualBgm || scoreCfg.overrideBgm));

    if (useScoreEngine) {
      scoreResult = synthesizeProjectScore(project, { timeline, durationMs: totalMs, score: scoreCfg });
      beatGrid = scoreResult.beatGrid;
      transitionSfxStats = scoreResult.transitionSfxStats;
      const envelope = duckingEnvelope(voice, sampleRate, { duckingDb: scoreCfg.duckingDb ?? -14 });
      const hasVoice = normalizedCount > 0;
      const baseVol = Math.min(1, Math.max(0, scoreCfg.baseVolume ?? 0.24));
      const volume = hasVoice ? baseVol : Math.min(0.95, Math.max(0.75, baseVol * 2.6));
      const scoreLen = Math.min(count, Math.floor(scoreResult.samples.length / 2));
      for (let i = 0; i < scoreLen; i++) {
        const gain = volume * (hasVoice ? gainAt(envelope, i) : 1);
        const l = scoreResult.samples[i * 2] * gain;
        const r = scoreResult.samples[i * 2 + 1] * gain;
        stereo[i * 2] += l;
        stereo[i * 2 + 1] += r;
        if (bgmStem) { bgmStem[i * 2] += l; bgmStem[i * 2 + 1] += r; }
      }
    }

    for (const bgm of project.tracks.audio.bgm) {
      if (bgm.muted) continue;
      if (bgm.bpm && !beatGrid) {
        beatGrid = { bpm: bgm.bpm, offsetMs: bgm.beatOffsetMs || 0, beatDurationMs: 60000 / bgm.bpm, key: 'Dm' };
      }
      const decoded = await decodeAudio(sourceFile(projectDir, bgm.src, cleanup), { ...options, channels: 2 });
      const sourceCount = decoded.samples.length / 2;
      if (!sourceCount) continue;
      const start = Math.max(0, Math.round((bgm.startMs || 0) * 48)), end = Math.min(count, Math.round((bgm.endMs ?? totalMs) * 48));
      const envelope = duckingEnvelope(voice, sampleRate, { duckingDb: bgm.duckingDb ?? -14 });
      const volume = Math.min(1, Math.max(0, bgm.baseVolume ?? 0.22));
      for (let i = start; i < end; i++) {
        const local = i - start;
        if (bgm.loop === false && local >= sourceCount) break;
        const fade = Math.min(1, local / Math.max(1, (bgm.fadeInMs ?? 800) * 48), (end - i) / Math.max(1, (bgm.fadeOutMs ?? 1500) * 48));
        const gain = volume * fade * gainAt(envelope, i), sourceIndex = local % sourceCount;
        const l = decoded.samples[sourceIndex * 2] * gain;
        const r = decoded.samples[sourceIndex * 2 + 1] * gain;
        stereo[i * 2] += l; stereo[i * 2 + 1] += r;
        if (bgmStem) { bgmStem[i * 2] += l; bgmStem[i * 2 + 1] += r; }
      }
    }
    const events = sfxEvents(timeline, project.tracks.audio.sfx, { skipTransitionSfx: useScoreEngine });
    for (let index = 0; index < events.length; index++) {
      const event = events[index], samples = synthesizeSfx(event.kind, sampleRate, index + 17, beatGrid?.key || 'Dm'), start = Math.round(event.timeMs * 48);
      for (let i = 0; i < samples.length && start + i < count; i++) if (start + i >= 0) {
        stereo[(start + i) * 2] += samples[i] * event.volume; stereo[(start + i) * 2 + 1] += samples[i] * event.volume;
      }
    }
    for (const clip of project.tracks.audio.sfx.filter((item) => item.src && !item.muted)) {
      const decoded = await decodeAudio(sourceFile(projectDir, clip.src, cleanup), options), start = Math.round((clip.startMs || 0) * 48);
      for (let i = 0; i < decoded.samples.length && start + i < count; i++) if (start + i >= 0) for (let channel = 0; channel < 2; channel++) stereo[(start + i) * 2 + channel] += decoded.samples[i] * (clip.volume ?? 0.25);
    }
    if (timeline.cuts.length) {
      stereo = cutPcm(stereo, sampleRate, 2, timeline.cuts);
      if (bgmStem) bgmStem = cutPcm(bgmStem, sampleRate, 2, timeline.cuts);
      if (durationMs) { const padded = new Float32Array(Math.ceil(durationMs * 48) * 2); padded.set(stereo.subarray(0, padded.length)); stereo = padded; }
    }
    for (const sample of stereo) peak = Math.max(peak, Math.abs(sample));
    const limiterGain = peak > 0.98 ? 0.98 / peak : 1;
    if (limiterGain < 1) for (let i = 0; i < stereo.length; i++) stereo[i] *= limiterGain;
    const wav = pcmToWav(stereo, sampleRate, 2);
    const src = writeAsset(projectDir, 'audio', wav, 'wav', 'mix');
    if (outputPath) atomicWrite(resolve(outputPath), wav);
    const totalSfxCount = events.length + (scoreResult?.transitionSfxEvents?.length || 0);
    return {
      src,
      outputPath: outputPath ? resolve(outputPath) : resolveProjectAsset(projectDir, src),
      durationMs: Math.round(stereo.length / 96),
      sampleRate,
      channels: 2,
      normalizedVoices: normalizedCount,
      voiceTargetLufs: -14,
      sfxEvents: totalSfxCount,
      limiterGain,
      beatGrid,
      score: scoreResult ? { preset: scoreResult.preset, key: scoreResult.key, bpm: scoreResult.bpm, sections: scoreResult.sections } : null,
      transitionSfxStats: transitionSfxStats || {
        totalCuts: Math.max(0, timeline.scenes.length - 1),
        cutsWithSfx: events.filter((e) => !['click', 'typing'].includes(e.kind)).length,
        silentCuts: Math.max(0, timeline.scenes.length - 1 - events.filter((e) => !['click', 'typing'].includes(e.kind)).length),
        noiseWhooshCount: events.filter((e) => e.kind === 'soft-whoosh' || e.kind === 'whoosh').length,
        impactCount: events.filter((e) => e.kind === 'impact').length,
        consecutiveRepeats: 0,
      },
      samples: options.includeSamples ? stereo : undefined,
      voiceSamples: options.includeAuditStems ? voice : undefined,
      bgmSamples: options.includeAuditStems ? bgmStem : undefined,
    };
  } finally { for (const file of cleanup) if (existsSync(file)) unlinkSync(file); }
}

/** Atomic final rename keeps a cancelled render from replacing an existing deliverable. */
export async function exportMuxedVideo(videoPath, audioPath, outputPath, options = {}) {
  if ([resolve(videoPath), resolve(audioPath)].includes(resolve(outputPath))) throw new Error('Output must not overwrite source media.');
  const temporary = join(dirname(resolve(outputPath)), `.render_${randomUUID()}.mp4`);
  try {
    await runMediaCommand(options.ffmpeg || 'ffmpeg', ['-v', 'error', '-y', '-i', resolve(videoPath), '-i', resolve(audioPath), '-map', '0:v:0', '-map', '1:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', temporary], options);
    const info = await probeMedia(temporary, options);
    if (!info.streams.some((stream) => stream.codec_type === 'video') || !info.streams.some((stream) => stream.codec_type === 'audio')) throw new Error('Final video is missing a required media track.');
    renameSync(temporary, resolve(outputPath)); return { outputPath: resolve(outputPath), ...info };
  } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
