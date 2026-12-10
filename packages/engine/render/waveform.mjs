import { statSync } from 'node:fs';
import { decodeAudio } from './media.mjs';
const cache = new Map();
export async function audioWaveform(file, options = {}) {
  const bins = Math.max(32, Math.min(4096, Math.round(options.bins || 512))), stat = statSync(file);
  const key = `${file}:${stat.size}:${stat.mtimeMs}:${bins}`;
  if (cache.has(key)) return cache.get(key);
  const work = (async () => {
    const decoded = await decodeAudio(file, { ...options, sampleRate: 16000 }), peaks = [], rms = [];
    const stride = Math.max(1, Math.ceil(decoded.samples.length / bins));
    for (let start = 0; start < decoded.samples.length; start += stride) {
      let peak = 0, energy = 0, count = 0;
      for (let i = start; i < Math.min(decoded.samples.length, start + stride); i++) { const sample = decoded.samples[i]; peak = Math.max(peak, Math.abs(sample)); energy += sample * sample; count++; }
      peaks.push(Math.round(Math.min(1, peak) * 10000) / 10000); rms.push(Math.round(Math.sqrt(energy / count) * 10000) / 10000);
    }
    return { durationMs: decoded.durationMs, sampleRate: 16000, peaks, rms };
  })();
  cache.set(key, work); if (cache.size > 64) cache.delete(cache.keys().next().value);
  try { return await work; } catch (error) { cache.delete(key); throw error; }
}
