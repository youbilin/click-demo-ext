/**
 * ClickVideo v4 Offline Pure-JS Beat Grid & BPM Analyzer for Local User BGM.
 *
 * Decodes audio at 11025Hz mono, extracts a 20ms-window low-frequency onset envelope,
 * runs weighted autocorrelation across [70, 165] BPM to detect tempo & phase offset,
 * and emits deterministic beatsMs[] for visual choreography synchronization.
 */

import { decodeAudio } from './media.mjs';

const ANALYSIS_SR = 11025;
const HOP_MS = 20;

/**
 * Pure-JS onset-strength + autocorrelation BPM detector on mono Float32Array PCM.
 */
export function detectBeatGridFromSamples(samples, sampleRate = ANALYSIS_SR, { minBpm = 70, maxBpm = 165 } = {}) {
  const totalSamples = samples?.length || 0;
  const durationMs = Math.round((totalSamples / Math.max(1, sampleRate)) * 1000);
  if (totalSamples < sampleRate * 0.8) {
    const bpm = 104;
    const beatDurationMs = 60000 / bpm;
    return { bpm, offsetMs: 0, beatDurationMs, beatsMs: [0], confidence: 0, durationMs };
  }

  // 1-pole low-pass filter (~240 Hz) to emphasize kick/bass rhythmic pulse
  const alpha = 1 - Math.exp((-2 * Math.PI * 240) / sampleRate);
  const hop = Math.max(1, Math.round((sampleRate * HOP_MS) / 1000));
  const frameCount = Math.floor(totalSamples / hop);
  const energy = new Float32Array(frameCount);

  let lp = 0;
  for (let f = 0; f < frameCount; f += 1) {
    let sumSq = 0;
    const base = f * hop;
    for (let i = 0; i < hop; i += 1) {
      lp += alpha * (samples[base + i] - lp);
      sumSq += lp * lp;
    }
    energy[f] = Math.sqrt(sumSq / hop);
  }

  // Positive 1st-order onset strength function (half-wave rectified flux)
  const onset = new Float32Array(frameCount);
  let meanOnset = 0;
  for (let f = 1; f < frameCount; f += 1) {
    const diff = energy[f] - energy[f - 1];
    onset[f] = diff > 0 ? diff : 0;
    meanOnset += onset[f];
  }
  meanOnset /= Math.max(1, frameCount);

  if (meanOnset < 1e-6) {
    // Pure ambient/constant pad without strong rhythmic transients
    const bpm = 96;
    const beatDurationMs = 60000 / bpm;
    const beatsMs = [];
    for (let t = 0; t < durationMs; t += beatDurationMs) beatsMs.push(Math.round(t));
    return { bpm, offsetMs: 0, beatDurationMs, beatsMs, confidence: 0.1, durationMs };
  }

  // Zero-mean onset for clean autocorrelation
  for (let f = 0; f < frameCount; f += 1) onset[f] = Math.max(0, onset[f] - meanOnset * 0.4);

  const minLag = Math.max(4, Math.floor((60000 / maxBpm) / HOP_MS));
  const maxLag = Math.min(Math.floor(frameCount / 2), Math.ceil((60000 / minBpm) / HOP_MS));

  let bestLag = Math.round((60000 / 104) / HOP_MS);
  let bestScore = -1;
  let avgScore = 0;
  let lagsTested = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let corr = 0;
    const lim = frameCount - lag;
    for (let i = 0; i < lim; i += 1) corr += onset[i] * onset[i + lag];
    corr /= Math.max(1, lim);

    // Mild Gaussian perceptual prior centered around 112 BPM to avoid half/double-time confusion
    const bpmCand = 60000 / (lag * HOP_MS);
    const prior = 0.82 + 0.18 * Math.exp(-(((Math.log2(bpmCand / 112)) ** 2) / 0.32));
    const score = corr * prior;
    avgScore += score;
    lagsTested += 1;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic peak interpolation around bestLag for sub-frame BPM accuracy
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const evalCorr = (lag) => {
      let c = 0;
      const lim = frameCount - lag;
      for (let i = 0; i < lim; i += 1) c += onset[i] * onset[i + lag];
      return c / Math.max(1, lim);
    };
    const y0 = evalCorr(bestLag - 1);
    const y1 = evalCorr(bestLag);
    const y2 = evalCorr(bestLag + 1);
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-12) {
      const delta = Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom));
      refinedLag = bestLag + delta;
    }
  }

  const bpm = Math.round(Math.max(minBpm, Math.min(maxBpm, 60000 / (refinedLag * HOP_MS))));
  const beatDurationMs = 60000 / bpm;

  // Phase offset alignment: find starting phase in [0, beatDurationMs) maximizing onset hits
  const phaseSteps = Math.max(8, Math.round(beatDurationMs / HOP_MS));
  let bestPhase = 0;
  let bestPhaseSum = -1;
  for (let p = 0; p < phaseSteps; p += 1) {
    let sum = 0;
    for (let t = p * HOP_MS; t < durationMs; t += beatDurationMs) {
      const idx = Math.round(t / HOP_MS);
      if (idx >= 0 && idx < frameCount) sum += onset[idx];
    }
    if (sum > bestPhaseSum) {
      bestPhaseSum = sum;
      bestPhase = p * HOP_MS;
    }
  }

  const offsetMs = Math.round(bestPhase);
  const beatsMs = [];
  for (let t = offsetMs; t < durationMs; t += beatDurationMs) {
    beatsMs.push(Math.round(t));
  }

  const meanAll = avgScore / Math.max(1, lagsTested);
  const confidence = meanAll > 0 ? Math.min(1, Math.round(((bestScore / meanAll - 1) / 3) * 100) / 100) : 0;

  return { bpm, offsetMs, beatDurationMs: Math.round(beatDurationMs * 100) / 100, beatsMs, confidence, durationMs };
}

/**
 * Decodes a local MP3/WAV/FLAC file via FFmpeg at 11025Hz mono and computes its beat grid.
 */
export async function analyzeBgmBeatGrid(filePath, options = {}) {
  const decoded = await decodeAudio(filePath, { ...options, sampleRate: ANALYSIS_SR, channels: 1 });
  return detectBeatGridFromSamples(decoded.samples, decoded.sampleRate, options);
}
