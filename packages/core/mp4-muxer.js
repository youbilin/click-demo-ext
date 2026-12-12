/**
 * Minimal ISO-BMFF (MP4) muxer for WebCodecs H.264 output.
 *
 * Scope: exactly what ClickVideo needs — a single video track, non-fragmented,
 * `ftyp` + `mdat` + `moov` in that order so no size prediction is required.
 * The `avcC` box is taken verbatim from WebCodecs' decoder configuration
 * description, which is already an AVCDecoderConfigurationRecord.
 *
 * Everything here is pure array manipulation: it runs in the page, in a worker,
 * and in Node.js (which is how the test-suite verifies the box layout).
 */

import { sampleTimelineState, sceneAtTime } from './motion-engine.js';
import { hexToRgba, normalizeDirector, resolveBackdrop, resolveCursorStyle, resolveHighlightStyle } from './director.js';
import { drawStepAnnotations, drawKeystrokeBadge } from './blog-exporter.js';
import { drainEncoderQueue } from './preview-cache.js';
import { renderTypingStep } from './typing-renderer.js';

const TIMESCALE = 1_000_000; // microseconds, matches WebCodecs timestamps

export const MP4_PRESETS = {
  compact: { label: 'Compact (720p · 24fps)', maxWidth: 1280, fps: 24, bpp: 0.08 },
  balanced: { label: 'Balanced (1080p · 30fps)', maxWidth: 1600, fps: 30, bpp: 0.12 },
  high: { label: 'High (1080p · 60fps)', maxWidth: 1920, fps: 60, bpp: 0.16 },
};

function box(type, payload) {
  const size = 8 + payload.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function fullBox(type, version, flags, payload) {
  const head = new Uint8Array(4);
  head[0] = version;
  head[1] = (flags >> 16) & 0xff;
  head[2] = (flags >> 8) & 0xff;
  head[3] = flags & 0xff;
  return box(type, concat([head, payload]));
}

function concat(chunks) {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function u8(...values) {
  return Uint8Array.from(values);
}

function u16(...values) {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint16(i * 2, v));
  return out;
}

function u32(...values) {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  values.forEach((v, i) => view.setUint32(i * 4, v >>> 0));
  return out;
}

function matrix() {
  // Unity transformation matrix, 9.16 fixed-point for 1.0 / 0.0.
  return u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);
}

/**
 * Picks the lowest H.264 profile/level that can actually carry this frame size.
 *
 * WebCodecs rejects a configuration whose coded area exceeds the level's MACROBLOCK
 * budget — AVC level 3.1 caps out at 921,600 pixels (1280x720), which a 1280x800
 * capture already exceeds. Levels are cumulative, so we walk up until the budget
 * and the macroblock-per-frame count both fit.
 *
 * @returns {{ codec: string, maxMacroblocksPerFrame: number, maxCodedArea: number }}
 */
export function chooseAvcLevel(width, height) {
  const MB = 16;
  const mbW = Math.ceil(width / MB);
  const mbH = Math.ceil(height / MB);
  const mbPerFrame = mbW * mbH;
  const codedArea = width * height;

  // [level, maxMacroblocksPerFrame, maxCodedArea] from the H.264 spec (Table A-1).
  const LEVELS = [
    [0x1f, 3600, 921_600], // 3.1
    [0x20, 8192, 2_097_152], // 3.2
    [0x28, 8192, 2_097_152], // 4.0
    [0x2a, 8704, 2_228_224], // 4.1
    [0x32, 22080, 5_652_480], // 4.2
    [0x33, 36864, 9_437_184], // 5.0
    [0x34, 36864, 9_437_184], // 5.1
  ];

  const fit = LEVELS.find(([, maxMb, maxArea]) => mbPerFrame <= maxMb && codedArea <= maxArea);
  const level = fit ? fit[0] : 0x1f;
  // Codec strings are `avc1.PPCCLL`: profile idc, constraint flags, level idc, each
  // as two hex digits. Baseline profile (0x42) with no constraint flags, so the
  // sequence is always `avc1.4200` + the level byte.
  return {
    codec: `avc1.4200${level.toString(16).padStart(2, '0')}`,
    maxMacroblocksPerFrame: fit ? fit[1] : 3600,
    maxCodedArea: fit ? fit[2] : 921_600,
  };
}

/**
 * Shrinks a requested size until it fits the encoder's hard limits and is even in
 * both dimensions (4:2:0 chroma requires it).
 */
export function fitFrameSize(width, height, limit = 1920) {
  let w = Math.max(2, Math.round(width));
  let h = Math.max(2, Math.round(height));
  const scale = Math.min(1, limit / Math.max(w, h));
  w = Math.max(2, Math.round(w * scale));
  h = Math.max(2, Math.round(h * scale));

  // Stay under 1920x1080-equivalent coded area even after rounding.
  const AREA_CAP = 1920 * 1080;
  if (w * h > AREA_CAP) {
    const shrink = Math.sqrt(AREA_CAP / (w * h));
    w = Math.round(w * shrink);
    h = Math.round(h * shrink);
  }
  return { width: w - (w % 2), height: h - (h % 2) };
}

/**
 * Builds an ISO 14496-3 AudioSpecificConfig (2 bytes for AAC-LC).
 */
export function buildAacAudioSpecificConfig(sampleRate = 48000, channels = 1) {
  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  let freqIdx = RATES.indexOf(Math.round(sampleRate));
  if (freqIdx < 0) freqIdx = 3; // 48000 Hz fallback
  const aot = 2; // AAC-LC
  const ch = Math.max(1, Math.min(7, Math.round(channels)));
  return Uint8Array.from([
    (aot << 3) | (freqIdx >> 1),
    ((freqIdx & 1) << 7) | (ch << 3),
  ]);
}

function esdsBox(audioSpecificConfig) {
  const asc = audioSpecificConfig || buildAacAudioSpecificConfig(48000, 1);
  const decSpecific = concat([u8(0x05, asc.length), asc]);
  const decConfig = concat([
    u8(0x04, 13 + decSpecific.length),
    u8(0x40, 0x15, 0x00, 0x06, 0x00),
    u32(128000, 128000),
    decSpecific,
  ]);
  const slConfig = u8(0x06, 0x01, 0x02);
  const esDesc = concat([
    u8(0x03, 3 + decConfig.length + slConfig.length),
    u16(2),
    u8(0x00),
    decConfig,
    slConfig,
  ]);
  return fullBox('esds', 0, 0, esDesc);
}

/**
 * Synthesizes crisp tactile click sound impulses + resampled voiceover clips
 * across the entire timeline into a single mono Float32Array PCM stream.
 */
export function synthesizeTimelineAudioPcm(timeline, options = {}) {
  const sampleRate = Math.max(8000, Math.round(options.sampleRate || 48000));
  const totalSamples = Math.max(1, Math.ceil(((timeline?.totalMs || 1000) / 1000) * sampleRate));
  const pcm = new Float32Array(totalSamples);
  const includeClickSfx = options.includeClickSfx !== false;
  const voiceBuffers = options.voiceoverBuffers || null;
  let hasSignal = false;

  for (const scene of timeline?.scenes || []) {
    // 1. Soft tactile click impulse at impact beat (t = 0.82)
    if (includeClickSfx && scene.kind !== 'result' && scene.kind !== 'pan') {
      const impactMs = scene.startMs + (scene.durationMs || 900) * 0.82;
      const startSample = Math.round((impactMs / 1000) * sampleRate);
      const clickLen = Math.round(0.036 * sampleRate);
      for (let i = 0; i < clickLen; i += 1) {
        const idx = startSample + i;
        if (idx < 0 || idx >= totalSamples) continue;
        const sec = i / sampleRate;
        const env = Math.exp(-sec * 125) * (1 - Math.exp(-sec * 950));
        const freq = 620 - 480 * (i / clickLen);
        const body = Math.sin(2 * Math.PI * freq * sec) * 0.16;
        const snap = (i < clickLen * 0.14 ? Math.sin(2 * Math.PI * 1950 * sec) * 0.08 : 0);
        pcm[idx] += (body + snap) * env;
        hasSignal = true;
      }
    }

    // 2. Per-step voiceover clip linearly resampled to timeline sampleRate
    const clip = voiceBuffers instanceof Map ? voiceBuffers.get(scene.id) : voiceBuffers?.[scene.id];
    if (clip?.samples?.length) {
      const srcRate = clip.sampleRate || sampleRate;
      const ratio = srcRate / sampleRate;
      const offsetSample = Math.round(((scene.startMs + 80) / 1000) * sampleRate);
      const outLen = Math.floor(clip.samples.length / ratio);
      const maxSceneEnd = Math.min(totalSamples, Math.round(((scene.endMs || timeline.totalMs) / 1000) * sampleRate));
      const fadeSamples = Math.round(0.008 * sampleRate);
      for (let j = 0; j < outLen; j += 1) {
        const idx = offsetSample + j;
        if (idx < 0 || idx >= maxSceneEnd) continue;
        const srcPos = j * ratio;
        const lo = Math.min(clip.samples.length - 1, Math.floor(srcPos));
        const hi = Math.min(clip.samples.length - 1, lo + 1);
        const frac = srcPos - lo;
        let sample = clip.samples[lo] + (clip.samples[hi] - clip.samples[lo]) * frac;
        if (j < fadeSamples) sample *= j / fadeSamples;
        else if (j > outLen - fadeSamples) sample *= (outLen - j) / fadeSamples;
        pcm[idx] += sample;
        hasSignal = true;
      }
    }
  }

  let peak = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  if (peak > 0.96) {
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = Math.tanh(pcm[i]);
    }
  }
  return { pcm, sampleRate, hasSignal };
}

/**
 * @param {object} options
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.fps
 * @param {Uint8Array} options.avcC           AVCDecoderConfigurationRecord
 * @param {Array<{data: Uint8Array, durationUs: number, isKey: boolean}>} options.samples
 * @param {object} [options.audio]          optional encoded AAC audio track
 * @returns {Uint8Array}
 */
export function muxMp4({ width, height, fps = 30, avcC, samples, timescale = TIMESCALE, audio = null }) {
  if (!samples?.length) throw new Error('muxMp4: no samples');

  const ftyp = box('ftyp', concat([ascii('isom'), u32(0x200), ascii('isomiso2avc1mp41')]));
  const audioSamples = Array.isArray(audio?.samples) && audio.samples.length ? audio.samples : [];
  const hasAudio = audioSamples.length > 0;

  // --- mdat: 8-byte header + video payloads + optional audio payloads -------
  const videoBytesLen = samples.reduce((sum, s) => sum + s.data.length, 0);
  const audioBytesLen = audioSamples.reduce((sum, s) => sum + s.data.length, 0);
  const mdatHeader = new Uint8Array(8);
  new DataView(mdatHeader.buffer).setUint32(0, videoBytesLen + audioBytesLen + 8);
  mdatHeader.set(ascii('mdat'), 4);

  let running = ftyp.length + 8;
  const offsets = samples.map((sample) => {
    const offset = running;
    running += sample.data.length;
    return offset;
  });
  const audioOffsets = audioSamples.map((sample) => {
    const offset = running;
    running += sample.data.length;
    return offset;
  });

  // --- video track (track 1) ------------------------------------------------
  const sampleDurations = samples.map((s) => Math.max(1, Math.round(s.durationUs || Math.round(timescale / fps))));
  const sttsEntries = [];
  for (const duration of sampleDurations) {
    const last = sttsEntries[sttsEntries.length - 1];
    if (last && last.delta === duration) last.count += 1;
    else sttsEntries.push({ count: 1, delta: duration });
  }

  const stts = fullBox('stts', 0, 0, concat([
    u32(sttsEntries.length),
    ...sttsEntries.map((e) => concat([u32(e.count), u32(e.delta)])),
  ]));

  const keyframes = samples.map((s, i) => ({ i, key: s.isKey })).filter((s) => s.key);
  const stss = keyframes.length === samples.length
    ? new Uint8Array(0)
    : fullBox('stss', 0, 0, concat([u32(keyframes.length), ...keyframes.map((k) => u32(k.i + 1))]));

  const stsc = fullBox('stsc', 0, 0, concat([u32(1), u32(1), u32(1), u32(1)]));
  const stsz = fullBox('stsz', 0, 0, concat([u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))]));
  const stco = fullBox('stco', 0, 0, concat([u32(offsets.length), ...offsets.map((o) => u32(o))]));

  const avc1Header = concat([
    new Uint8Array(6),
    u16(1),
    new Uint8Array(16),
    u16(width, height),
    u32(0x00480000, 0x00480000),
    u32(0),
    u16(1),
    new Uint8Array(32),
    u16(0x0018),
    u16(0xffff),
  ]);

  const avc1Box = box('avc1', concat([avc1Header, box('avcC', avcC)]));
  const stsd = fullBox('stsd', 0, 0, concat([u32(1), avc1Box]));
  const stbl = box('stbl', concat([stsd, stts, ...(stss.length ? [stss] : []), stsc, stsz, stco]));

  const vmhd = fullBox('vmhd', 0, 1, concat([u16(0), u16(0, 0, 0)]));
  const dref = fullBox('dref', 0, 0, concat([u32(1), fullBox('url ', 0, 1, new Uint8Array(0))]));
  const dinf = box('dinf', dref);
  const minf = box('minf', concat([vmhd, dinf, stbl]));

  const duration = sampleDurations.reduce((sum, d) => sum + d, 0);
  const movieTimescale = 1000;
  // ISO 14496-12 §8.3.2.2: tkhd.duration MUST be expressed in mvhd's timescale (ms),
  // whereas mdhd.duration is in the media timescale (microseconds).
  const videoMovieDuration = Math.max(1, Math.round((duration / timescale) * movieTimescale));
  const mdhd = fullBox('mdhd', 0, 0, concat([u32(0, 0, timescale, duration), u16(0x55c4, 0)]));
  const hdlr = fullBox('hdlr', 0, 0, concat([
    u32(0),
    ascii('vide'),
    new Uint8Array(12),
    ascii('ClickVideo Video'),
    u8(0),
  ]));
  const mdia = box('mdia', concat([mdhd, hdlr, minf]));

  const tkhd = fullBox('tkhd', 0, 3, concat([
    u32(0, 0, 1, 0, videoMovieDuration),
    new Uint8Array(8),
    u16(0, 0, 0, 0),
    matrix(),
    u32(width * 65536, height * 65536),
  ]));
  const trak = box('trak', concat([tkhd, mdia]));

  // --- optional audio track (track 2) ---------------------------------------
  let audioTrak = null;
  let audioMovieDuration = 0;
  if (hasAudio) {
    const aRate = Math.max(8000, Math.round(audio.sampleRate || 48000));
    const aChannels = Math.max(1, Math.min(7, Math.round(audio.channels || 1)));
    const aDurations = audioSamples.map((s) =>
      Math.max(1, Math.round(s.durationSamples || ((s.durationUs || Math.round((1024 * 1_000_000) / aRate)) * aRate) / 1_000_000)),
    );
    const aSttsEntries = [];
    for (const d of aDurations) {
      const last = aSttsEntries[aSttsEntries.length - 1];
      if (last && last.delta === d) last.count += 1;
      else aSttsEntries.push({ count: 1, delta: d });
    }
    const aStts = fullBox('stts', 0, 0, concat([
      u32(aSttsEntries.length),
      ...aSttsEntries.map((e) => concat([u32(e.count), u32(e.delta)])),
    ]));
    const aStsc = fullBox('stsc', 0, 0, concat([u32(1), u32(1), u32(1), u32(1)]));
    const aStsz = fullBox('stsz', 0, 0, concat([u32(0), u32(audioSamples.length), ...audioSamples.map((s) => u32(s.data.length))]));
    const aStco = fullBox('stco', 0, 0, concat([u32(audioOffsets.length), ...audioOffsets.map((o) => u32(o))]));

    const mp4aHeader = concat([
      new Uint8Array(6),
      u16(1),
      u32(0, 0),
      u16(aChannels, 16, 0, 0),
      u32((aRate & 0xffff) << 16),
    ]);
    const asc = audio.audioConfig || buildAacAudioSpecificConfig(aRate, aChannels);
    const mp4aBox = box('mp4a', concat([mp4aHeader, esdsBox(asc)]));
    const aStsd = fullBox('stsd', 0, 0, concat([u32(1), mp4aBox]));
    const aStbl = box('stbl', concat([aStsd, aStts, aStsc, aStsz, aStco]));
    const smhd = fullBox('smhd', 0, 0, u16(0, 0));
    const aDinf = box('dinf', fullBox('dref', 0, 0, concat([u32(1), fullBox('url ', 0, 1, new Uint8Array(0))])));
    const aMinf = box('minf', concat([smhd, aDinf, aStbl]));
    const aTotalDuration = aDurations.reduce((sum, d) => sum + d, 0);
    audioMovieDuration = Math.max(1, Math.round((aTotalDuration / aRate) * movieTimescale));
    const aMdhd = fullBox('mdhd', 0, 0, concat([u32(0, 0, aRate, aTotalDuration), u16(0x55c4, 0)]));
    const aHdlr = fullBox('hdlr', 0, 0, concat([
      u32(0),
      ascii('soun'),
      new Uint8Array(12),
      ascii('ClickVideo Audio'),
      u8(0),
    ]));
    const aMdia = box('mdia', concat([aMdhd, aHdlr, aMinf]));
    const aTkhd = fullBox('tkhd', 0, 3, concat([
      u32(0, 0, 2, 0, audioMovieDuration),
      new Uint8Array(8),
      u16(0, 0, 0x0100, 0),
      matrix(),
      u32(0, 0),
    ]));
    audioTrak = box('trak', concat([aTkhd, aMdia]));
  }

  const movieDuration = Math.max(videoMovieDuration, audioMovieDuration);
  const mvhd = fullBox('mvhd', 0, 0, concat([
    u32(0, 0, movieTimescale, movieDuration),
    u32(0x00010000),
    u16(0x0100, 0),
    new Uint8Array(8),
    matrix(),
    new Uint8Array(24),
    u32(hasAudio ? 3 : 2), // next_track_ID
  ]));

  const moov = box('moov', concat(audioTrak ? [mvhd, trak, audioTrak] : [mvhd, trak]));

  return concat([
    ftyp,
    mdatHeader,
    ...samples.map((s) => s.data),
    ...audioSamples.map((s) => s.data),
    moov,
  ]);
}

function ascii(text) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/**
 * Renders the timeline in a page context and encodes it with WebCodecs into an
 * MP4. Requires `VideoEncoder` + a canvas; both exist in Chrome 94+.
 *
 * @param {object} timeline   output of buildTimeline()
 * @param {object} options
 * @param {Record<string, HTMLImageElement>} options.frames  scene index -> image
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.fps
 * @param {(progress: number) => void} [options.onProgress]
 * @returns {Promise<Uint8Array>} MP4 bytes
 */
export class AudioExportError extends Error {
  constructor(code, message, cause) { super(message, { cause }); this.name = 'AudioExportError'; this.code = code; }
}

export async function prepareTimelineAudio(timeline, options = {}, environment = globalThis) {
  if (options.includeAudio === false) return null;
  const scenes = timeline?.scenes || [];
  const voiceScenes = scenes.filter((scene) => scene.audio?.dataUrl);
  const hasClicks = options.includeClickSfx !== false && scenes.some((scene) => scene.kind !== 'result' && scene.kind !== 'pan');
  if (!voiceScenes.length && !hasClicks) return null;
  const config = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 128_000 };
  if (!environment.AudioEncoder || !environment.AudioData) {
    throw new AudioExportError('audioUnsupported', 'This device cannot export audio. Disable Include audio to export a silent video.');
  }
  if (typeof environment.AudioEncoder.isConfigSupported === 'function') {
    const supported = await environment.AudioEncoder.isConfigSupported(config).catch(() => ({ supported: false }));
    if (!supported.supported) throw new AudioExportError('audioUnsupported', 'This device cannot encode the audio track. Disable Include audio to export a silent video.');
  }
  const voiceoverBuffers = new Map();
  if (voiceScenes.length) {
    const Context = environment.AudioContext || environment.webkitAudioContext;
    if (!Context) throw new AudioExportError('audioUnsupported', 'This device cannot read voiceover clips. Disable Include audio or use another browser.');
    const context = new Context();
    try {
      for (const scene of voiceScenes) {
        if (options.shouldCancel?.()) throw new DOMException('Export cancelled', 'AbortError');
        try {
          const response = await environment.fetch(scene.audio.dataUrl);
          if (!response.ok) throw new Error('Could not read clip');
          const decoded = await context.decodeAudioData(await response.arrayBuffer());
          if (!decoded.length || !decoded.numberOfChannels) throw new Error('Empty audio clip');
          const mono = new Float32Array(decoded.length);
          for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
            const data = decoded.getChannelData(channel);
            for (let i = 0; i < decoded.length; i++) mono[i] += data[i] / decoded.numberOfChannels;
          }
          voiceoverBuffers.set(scene.id, { samples: mono, sampleRate: decoded.sampleRate });
        } catch (error) {
          if (error.name === 'AbortError') throw error;
          throw new AudioExportError('audioClipFailed', `Could not read voiceover on step ${scenes.indexOf(scene) + 1}. Replace this clip or disable Include audio.`, error);
        }
      }
    } finally { await context.close().catch(() => {}); }
  }
  return { ...synthesizeTimelineAudioPcm(timeline, { includeClickSfx: options.includeClickSfx !== false, voiceoverBuffers }), config };
}

export async function renderMp4(timeline, options = {}) {
  if (typeof VideoEncoder === 'undefined') throw new Error('WebCodecs VideoEncoder is unavailable');

  const requested = fitFrameSize(options.width || 1280, options.height || 800);
  const { codec } = chooseAvcLevel(requested.width, requested.height);
  const width = requested.width;
  const height = requested.height;
  const fps = options.fps || 30;
  const frames = options.frames || {};
  // Validate every requested clip and device capability before encoding video.
  const audio = await prepareTimelineAudio(typeof timeline === 'function' ? timeline(width, height) : timeline, options);
  const canvas = options.canvas || (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas'));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const samples = [];
  let avcC = null;
  let encoderError = null;

  const encoder = new VideoEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description && !avcC) {
        avcC = new Uint8Array(meta.decoderConfig.description);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({
        data,
        durationUs: chunk.duration || Math.round(1_000_000 / fps),
        isKey: chunk.type === 'key',
      });
    },
    error(error) {
      encoderError = error;
    },
  });

  // Ask the platform what it actually supports before committing to a config.
  const config = {
    codec,
    width,
    height,
    bitrate: options.bitrate || Math.min(12_000_000, Math.round(width * height * fps * 0.12)),
    framerate: fps,
    latencyMode: 'quality',
    avc: { format: 'avc' },
  };

  if (typeof VideoEncoder.isConfigSupported === 'function') {
    const support = await VideoEncoder.isConfigSupported(config);
    if (!support.supported) {
      // Fall back to a smaller, universally supported canvas rather than failing.
      const fallbackW = Math.min(960, width);
      const smaller = fitFrameSize(fallbackW, Math.round((height * fallbackW) / width), fallbackW);
      config.width = smaller.width;
      config.height = smaller.height;
      config.codec = chooseAvcLevel(smaller.width, smaller.height).codec;
      config.bitrate = Math.min(config.bitrate, Math.round(smaller.width * smaller.height * fps * 0.1));
      canvas.width = smaller.width;
      canvas.height = smaller.height;
    }
  }

  encoder.configure(config);
  const outW = config.width;
  const outH = config.height;
  if (typeof timeline === 'function') timeline = timeline(outW, outH);

  const totalFrames = Math.max(1, Math.round((timeline.totalMs / 1000) * fps));
  const frameMicros = Math.round(1_000_000 / fps);
  const drawOpts = {
    showLabels: options.showLabels !== false,
    stageStyle: options.stageStyle || timeline.stageStyle || 'framed',
    director: options.director,
  };

  try {
    for (let f = 0; f < totalFrames; f += 1) {
      if (encoderError) throw encoderError;
      if (options.shouldCancel?.()) throw new DOMException('Export cancelled', 'AbortError');
      const tMs = (f * 1000) / fps;
      const frameImages = options.framesForScene
        ? await options.framesForScene(sceneAtTime(timeline, tMs))
        : frames;
      drawTimelineFrame(ctx, timeline, frameImages, tMs, outW, outH, drawOpts);

      const frame = new VideoFrame(canvas, { timestamp: f * frameMicros, duration: frameMicros });
      try {
        encoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      } finally {
        frame.close();
      }

      await drainEncoderQueue(encoder);
      if (f % 8 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      options.onProgress?.((f + 1) / totalFrames * 0.9);
    }
    await encoder.flush();
    if (encoderError) throw encoderError;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  if (!samples.length) throw new Error('No encoded samples');

  if (options.onProgress) options.onProgress(0.92);
  let audioTrack = null;
  if (audio?.hasSignal) {
    try {
      audioTrack = await encodePcmToAac(audio.pcm, audio.sampleRate, { ...options, config: audio.config });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      throw new AudioExportError('audioEncodeFailed', 'Audio encoding failed. Retry or disable Include audio to export a silent video.', error);
    }
  }
  if (options.shouldCancel?.()) throw new DOMException('Export cancelled', 'AbortError');

  if (options.onProgress) options.onProgress(0.96);
  const mp4 = muxMp4({ width: outW, height: outH, fps, avcC: avcC || defaultAvcC(), samples, audio: audioTrack });
  if (options.onProgress) options.onProgress(1);
  return mp4;
}

async function encodePcmToAac(pcm, sampleRate = 48000, options = {}) {
  const cfg = options.config || { codec: 'mp4a.40.2', sampleRate, numberOfChannels: 1, bitrate: 128_000 };
  const samples = [];
  let audioConfig = null;
  let encError = null;
  const encoder = new AudioEncoder({
    output(chunk, meta) {
      if (meta?.decoderConfig?.description && !audioConfig) {
        audioConfig = new Uint8Array(meta.decoderConfig.description);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({
        data,
        durationSamples: 1024,
        durationUs: chunk.duration || Math.round((1024 * 1_000_000) / sampleRate),
      });
    },
    error(err) {
      encError = err;
    },
  });
  encoder.configure(cfg);
  const chunkSize = 1024;
  try {
    for (let i = 0; i < pcm.length; i += chunkSize) {
      if (encError) throw encError;
      if (options.shouldCancel?.()) throw new DOMException('Export cancelled', 'AbortError');
      const frameData = new Float32Array(chunkSize);
      frameData.set(pcm.subarray(i, Math.min(pcm.length, i + chunkSize)));
      const audioData = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: chunkSize,
        numberOfChannels: 1,
        timestamp: Math.round((i * 1_000_000) / sampleRate),
        data: frameData,
      });
      try {
        encoder.encode(audioData);
      } finally {
        audioData.close();
      }
      await drainEncoderQueue(encoder, 8);
    }
    await encoder.flush();
    if (encError) throw encError;
    if (!samples.length) throw new Error('No audio samples were encoded.');
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  return {
    samples,
    sampleRate,
    channels: 1,
    audioConfig: audioConfig || buildAacAudioSpecificConfig(sampleRate, 1),
  };
}

/**
 * AVC configuration record from the encoder. The hard-coded fallback below is only
 * used by Node-side tests where no encoder exists; a real export always supplies
 * the `avcC` that WebCodecs reported.
 */
function defaultAvcC() {
  return Uint8Array.from([
    0x01, 0x42, 0x00, 0x28, 0xff, 0xe1, 0x00, 0x0c, 0x67, 0x42, 0x00, 0x28, 0xd9, 0x00, 0x50, 0x1e,
    0xd0, 0x40, 0x01, 0x00, 0x04, 0x68, 0xce, 0x3c, 0x80,
  ]);
}

function videoLayout(width, height, backdrop) {
  const padRatio = backdrop.framed ? Math.max(0.02, Math.min(0.08, (backdrop.padding || 24) / 560)) : 0;
  const winX = Math.round(width * padRatio);
  const winY = Math.round(height * (padRatio * 1.08));
  const winW = Math.max(2, width - winX * 2);
  const winH = Math.max(2, height - winY * 2);
  const chromeH = backdrop.framed && backdrop.windowChrome
    ? Math.max(20, Math.round(Math.min(34, winH * 0.048))) : 0;
  return { winX, winY, winW, winH, chromeH, vpW: winW, vpH: Math.max(2, winH - chromeH) };
}

export function videoViewport(width, height, stageStyle, director) {
  const { vpW, vpH } = videoLayout(width, height, resolveBackdrop(director, stageStyle));
  return { width: vpW, height: vpH };
}

function drawFittedFrame(ctx, image, fit, width, height) {
  if (!fit) {
    ctx.drawImage(image, 0, 0, width, height);
    return;
  }
  ctx.fillStyle = '#0f172a';
  if (fit.x > 0) {
    ctx.fillRect(0, 0, fit.x * width, height);
    ctx.fillRect((fit.x + fit.w) * width, 0, fit.x * width, height);
  }
  if (fit.y > 0) {
    ctx.fillRect(0, 0, width, fit.y * height);
    ctx.fillRect(0, (fit.y + fit.h) * height, width, fit.y * height);
  }
  ctx.drawImage(image, fit.x * width, fit.y * height, fit.w * width, fit.h * height);
}

/**
 * Draws one playback frame onto a 2D context:
 *  - Optional Screen-Studio framed gradient backdrop + rounded card with shadow
 *  - Context-driven zoom/pan/reframe + smoothstep cross-fade
 *  - Projected DOM target highlight glow box
 *  - Double concentric tactile click ripples
 *  - Crafted macOS dark+white-outline cursor (arrow / pointer / text) with tilt & bounce
 *  - Optional sleek step caption pill
 */
export function drawTimelineFrame(ctx, timeline, frames, timeMs, width, height, options = {}) {
  const st = sampleTimelineState(timeline, timeMs);
  if (!st) return;

  const { scene, sceneIndex, prevIndex, camera: cam, fadeAlpha } = st;
  const stageStyle = options.stageStyle ?? timeline.stageStyle ?? 'framed';
  const director = normalizeDirector(options.director || timeline.director, { stageStyle });
  const bd = resolveBackdrop(director, stageStyle);
  const framed = bd.framed;
  const hasChrome = framed && bd.windowChrome;

  // Compute the inner window & viewport boxes (framed adds wallpaper + optional macOS titlebar).
  const { winX, winY, winW, winH, chromeH, vpW, vpH } = videoLayout(width, height, bd);
  const vpX = winX;
  const vpY = winY + chromeH;
  const radius = framed ? Math.max(8, Math.round(width * ((bd.radius || 14) / 1100))) : 0;

  ctx.save();
  if (framed) {
    // Curated wallpaper gradient backdrop (aurora / midnight / sunset / ocean / emerald / pearl).
    const stops = bd.preset.stops || ['#0f172a', '#131d35', '#091529'];
    let bg = stops[0];
    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(0, 0, width, height);
      if (grad && typeof grad.addColorStop === 'function') {
        stops.forEach((color, idx) => {
          grad.addColorStop(stops.length > 1 ? idx / (stops.length - 1) : 0, color);
        });
        bg = grad;
      }
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Optional Style Skill procedural backdrop pattern (pure Canvas2D / Skia Fast Track compatible)
    if (bd.preset.grid && bd.preset.grid !== 'none') {
      ctx.save();
      const strokeCol = bd.preset.light ? 'rgba(15,23,42,0.07)' : 'rgba(226,232,240,0.07)';
      ctx.strokeStyle = strokeCol;
      ctx.fillStyle = strokeCol;
      const step = Math.max(28, Math.round(width / 32));
      if (bd.preset.grid === 'grid') {
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = step; gx < width; gx += step) { ctx.moveTo(gx, 0); ctx.lineTo(gx, height); }
        for (let gy = step; gy < height; gy += step) { ctx.moveTo(0, gy); ctx.lineTo(width, gy); }
        ctx.stroke();
      } else if (bd.preset.grid === 'dots') {
        for (let gx = step / 2; gx < width; gx += step) {
          for (let gy = step / 2; gy < height; gy += step) {
            ctx.fillRect(gx, gy, 2, 2);
          }
        }
      } else if (bd.preset.grid === 'micro-cross') {
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = step / 2; gx < width; gx += step) {
          for (let gy = step / 2; gy < height; gy += step) {
            ctx.moveTo(gx - 3, gy); ctx.lineTo(gx + 3, gy);
            ctx.moveTo(gx, gy - 3); ctx.lineTo(gx, gy + 3);
          }
        }
        ctx.stroke();
      } else if (bd.preset.grid === 'scanlines') {
        ctx.fillStyle = 'rgba(0,0,0,0.14)';
        for (let gy = 0; gy < height; gy += 4) ctx.fillRect(0, gy, width, 1);
      }
      ctx.restore();
    }

    // Subtle elevation shadow beneath the framed window card.
    if (bd.shadow !== false) {
      ctx.save();
      ctx.shadowColor = bd.preset.light ? 'rgba(15,23,42,0.28)' : 'rgba(2,6,23,0.72)';
      ctx.shadowBlur = Math.max(18, Math.round(width * 0.036));
      ctx.shadowOffsetY = Math.max(7, Math.round(height * 0.016));
      ctx.fillStyle = bd.preset.windowFrameColor || '#0f172a';
      drawRoundedRect(ctx, winX, winY, winW, winH, radius);
      ctx.fill();
      ctx.restore();
    }

    // Clip to rounded window card.
    drawRoundedRect(ctx, winX, winY, winW, winH, radius);
    ctx.clip();

    // Optional window chrome titlebar (inherits Style Skill windowFrameColor / windowBorderColor).
    if (hasChrome) {
      ctx.fillStyle = bd.preset.windowFrameColor || (bd.preset.light ? '#f1f5f9' : '#0f172a');
      ctx.fillRect(winX, winY, winW, chromeH);
      const dotR = Math.max(3, Math.round(chromeH * 0.19));
      const dotY = winY + chromeH / 2;
      const dotStart = winX + Math.round(chromeH * 0.55);
      const dotGap = Math.round(dotR * 3.1);
      const dots = bd.preset.windowChromeStyle === 'flat-minimal' || bd.preset.windowChromeStyle === 'editorial'
        ? [bd.preset.windowBorderColor || '#64748b', bd.preset.windowBorderColor || '#64748b', bd.preset.windowBorderColor || '#64748b']
        : ['#ff5f57', '#febc2e', '#28c840'];
      dots.forEach((col, idx) => {
        ctx.beginPath();
        ctx.arc(dotStart + idx * dotGap, dotY, dotR, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      });
      const winTitle = bd.windowTitle || hostnameOf(timeline.siteUrl);
      if (winTitle) {
        ctx.fillStyle = bd.preset.light ? 'rgba(15,23,42,0.55)' : 'rgba(226,232,240,0.55)';
        ctx.font = `500 ${Math.max(9, Math.round(chromeH * 0.4))}px ui-sans-serif, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(winTitle, winX + winW / 2, dotY);
      }
      ctx.fillStyle = bd.preset.windowBorderColor || (bd.preset.light ? 'rgba(15,23,42,0.08)' : 'rgba(148,163,184,0.16)');
      ctx.fillRect(winX, winY + chromeH - 1, winW, 1);
    }

    // Clip screen contents to viewport below titlebar.
    ctx.save();
    ctx.beginPath();
    ctx.rect(vpX, vpY, vpW, vpH);
    ctx.clip();
  } else {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, width, height);
  }

  const curImage = frames[sceneIndex] || frames[String(sceneIndex)];
  const prevImage = prevIndex >= 0 ? (frames[prevIndex] || frames[String(prevIndex)]) : null;

  ctx.save();
  if (curImage || prevImage) {
    ctx.translate(vpX + cam.tx * vpW, vpY + cam.ty * vpH);
    ctx.scale(cam.scale, cam.scale);
    if (prevImage && fadeAlpha < 1) {
      ctx.globalAlpha = 1;
      drawFittedFrame(ctx, prevImage, timeline.scenes[prevIndex].frameFit, vpW, vpH);
    }
    if (curImage) {
      ctx.globalAlpha = prevImage ? fadeAlpha : 1;
      drawFittedFrame(ctx, curImage, scene.frameFit, vpW, vpH);
    }
    if (scene.input) {
      renderTypingStep(ctx, scene, (st.sourceTimeMs ?? timeMs) - scene.startMs, { width: vpW, height: vpH,
        afterImage: frames[`${scene.id}:after`] || frames[`${sceneIndex}:after`],
        microImages: (scene.input.microFrames || []).map((frame, index) => ({ timeMs: frame.timeMs,
          image: frames[`${scene.id}:micro:${index}`] || frames[`${sceneIndex}:micro:${index}`] })).filter((frame) => frame.image),
      });
    }
    if (Array.isArray(scene.annotations) && scene.annotations.length) {
      ctx.globalAlpha = prevImage ? fadeAlpha : 1;
      drawStepAnnotations(ctx, scene.annotations, vpW, vpH);
    }
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = 'rgba(148,163,184,0.28)';
    ctx.font = `600 ${Math.round(vpW / 42)}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(`Step ${sceneIndex + 1}`, vpX + vpW / 2, vpY + vpH / 2);
  }
  ctx.restore();

  // Target DOM element spotlight dimming + 5-style highlight box.
  if (st.showCursor && st.targetRectStage && st.targetHighlightAlpha > 0.01) {
    const hl = resolveHighlightStyle(director);
    const scale = Math.max(0.65, vpW / 1280);
    const pad = Math.round(hl.padding * scale);
    const pulseBoost = hl.pulse && st.cursorPhase === 'click' ? Math.max(1, Math.round(1.5 * scale)) : 0;
    const tr = st.targetRectStage;
    const rx = vpX + tr.x * vpW - pad - pulseBoost;
    const ry = vpY + tr.y * vpH - pad - pulseBoost;
    const rw = tr.w * vpW + (pad + pulseBoost) * 2;
    const rh = tr.h * vpH + (pad + pulseBoost) * 2;
    const a = st.targetHighlightAlpha;
    const boxR = Math.min(Math.round(hl.radius * scale), Math.max(2, Math.min(rw, rh) * 0.45));

    if (director.spotlight.enabled && scene.spotlight !== false && director.spotlight.dimOpacity > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(vpX, vpY, vpW, vpH);
      traceRoundedRectSubpath(ctx, rx, ry, rw, rh, boxR);
      ctx.fillStyle = `rgba(8,10,14,${(a * director.spotlight.dimOpacity).toFixed(3)})`;
      ctx.fill('evenodd');
      ctx.restore();
    }

    if (scene.highlightEnabled !== false && hl.style !== 'none') {
      drawTargetHighlight(ctx, rx, ry, rw, rh, boxR, hl, a, scale);
    }
  }

  // Double concentric click ripples + crafted Screen-Studio cursor.
  if (st.showCursor) {
    const curStyle = resolveCursorStyle(director);
    const rScale = Math.max(0.6, vpW / 1280);
    const tx = vpX + st.targetStage.x * vpW;
    const ty = vpY + st.targetStage.y * vpH;

    if (curStyle.ripple !== 'none' && st.rippleInner >= 0) {
      const p = st.rippleInner;
      const easeOut = 1 - (1 - p) ** 2;
      ctx.save();
      ctx.beginPath();
      ctx.arc(tx, ty, (6 + easeOut * 26) * rScale, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(curStyle.clickColor, (1 - p) * 0.24);
      ctx.strokeStyle = hexToRgba(curStyle.clickColor, (1 - p) * 0.95);
      ctx.lineWidth = Math.max(2, 2.8 * rScale);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    if (curStyle.ripple === 'double' && st.rippleOuter >= 0) {
      const p = st.rippleOuter;
      const easeOut = 1 - (1 - p) ** 3;
      ctx.save();
      ctx.beginPath();
      ctx.arc(tx, ty, (12 + easeOut * 48) * rScale, 0, Math.PI * 2);
      ctx.strokeStyle = hexToRgba(curStyle.clickColor, (1 - p) * 0.62);
      ctx.lineWidth = Math.max(1.4, 2.0 * rScale);
      ctx.stroke();
      ctx.restore();
    }

    const curAlpha = st.cursorOpacity ?? 1;
    const curPxSize = Math.max(18, Math.round(vpW * 0.025 * curStyle.size));
    if (curAlpha > 0.01) {
      if (curStyle.motionBlur && Array.isArray(st.cursorTrail) && st.cursorTrail.length) {
        for (const ghost of st.cursorTrail) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, (ghost.alpha || 0.15) * curAlpha));
          drawCraftedCursor(ctx, vpX + ghost.x * vpW, vpY + ghost.y * vpH, {
            size: curPxSize,
            gesture: st.cursorGesture || 'arrow',
            scale: (st.cursorScale || 1) * 0.96,
            tiltDeg: st.cursorTiltDeg || 0,
            style: curStyle,
          });
          ctx.restore();
        }
      }

      const px = vpX + st.cursorStage.x * vpW;
      const py = vpY + st.cursorStage.y * vpH;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, curAlpha));
      drawCraftedCursor(ctx, px, py, {
        size: curPxSize,
        gesture: st.cursorGesture || 'arrow',
        scale: st.cursorScale || 1,
        tiltDeg: st.cursorTiltDeg || 0,
        style: curStyle,
      });
      ctx.restore();
    }
  }

  // Anchored floating callout card (Arcade style) inside viewport when configured.
  const calloutStyle = director.callout.style || 'floating';
  const showFloating =
    options.showLabels &&
    (calloutStyle === 'floating' || calloutStyle === 'both') &&
    st.showCursor &&
    st.targetRectStage &&
    st.targetHighlightAlpha > 0.15 &&
    (scene.calloutTitle || scene.calloutBody || scene.label);
  if (showFloating) {
    drawFloatingCallout(ctx, scene, st.targetRectStage, vpX, vpY, vpW, vpH, st.targetHighlightAlpha, director.callout);
  }

  if (scene.keystroke) {
    ctx.save();
    ctx.translate(vpX, vpY);
    drawKeystrokeBadge(ctx, scene.keystroke, vpW, vpH, { corner: 'bottom-right' });
    ctx.restore();
  }

  // Close viewport clip & draw hairline glass border around framed window.
  if (framed) {
    ctx.restore(); // pop viewport clip
    ctx.save();
    drawRoundedRect(ctx, winX + 0.5, winY + 0.5, winW - 1, winH - 1, radius);
    ctx.strokeStyle = bd.preset.light ? 'rgba(15,23,42,0.16)' : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();

  const showBar =
    options.showLabels &&
    scene.label &&
    (calloutStyle === 'bar' || calloutStyle === 'both' || (!showFloating && calloutStyle !== 'none'));
  if (showBar) {
    drawCaptionOverlay(ctx, scene, width, height, winY, director.caption);
  }
}

function hostnameOf(url) {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

function traceRoundedRectSubpath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawTargetHighlight(ctx, rx, ry, rw, rh, boxR, hl, alpha, scale) {
  const sw = Math.max(1.2, hl.strokeWidth * scale);
  ctx.save();
  if (hl.style === 'halo') {
    // Inner crisp white stroke + outer theme-color stroke + soft ambient glow (no muddy fill).
    ctx.shadowColor = hexToRgba(hl.color, alpha * 0.48);
    ctx.shadowBlur = Math.max(8, Math.round(14 * scale));
    drawRoundedRect(ctx, rx, ry, rw, rh, boxR);
    ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.92).toFixed(3)})`;
    ctx.lineWidth = sw + Math.max(1.2, 1.5 * scale);
    ctx.stroke();

    ctx.shadowBlur = 0;
    const expand = Math.max(0.8, 1.1 * scale);
    drawRoundedRect(ctx, rx - expand, ry - expand, rw + expand * 2, rh + expand * 2, boxR + expand);
    ctx.strokeStyle = hexToRgba(hl.color, alpha * 0.96);
    ctx.lineWidth = sw;
    ctx.stroke();
  } else if (hl.style === 'brackets') {
    const leg = Math.max(8, Math.min(22 * scale, Math.min(rw, rh) * 0.28));
    const cr = Math.min(boxR, leg * 0.45);
    const traceCorners = () => {
      ctx.beginPath();
      // Top-left
      ctx.moveTo(rx, ry + leg);
      ctx.lineTo(rx, ry + cr);
      ctx.quadraticCurveTo(rx, ry, rx + cr, ry);
      ctx.lineTo(rx + leg, ry);
      // Top-right
      ctx.moveTo(rx + rw - leg, ry);
      ctx.lineTo(rx + rw - cr, ry);
      ctx.quadraticCurveTo(rx + rw, ry, rx + rw, ry + cr);
      ctx.lineTo(rx + rw, ry + leg);
      // Bottom-right
      ctx.moveTo(rx + rw, ry + rh - leg);
      ctx.lineTo(rx + rw, ry + rh - cr);
      ctx.quadraticCurveTo(rx + rw, ry + rh, rx + rw - cr, ry + rh);
      ctx.lineTo(rx + rw - leg, ry + rh);
      // Bottom-left
      ctx.moveTo(rx + leg, ry + rh);
      ctx.lineTo(rx + cr, ry + rh);
      ctx.quadraticCurveTo(rx, ry + rh, rx, ry + rh - cr);
      ctx.lineTo(rx, ry + rh - leg);
    };
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceCorners();
    ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = sw + Math.max(1.6, 2 * scale);
    ctx.stroke();

    ctx.shadowColor = hexToRgba(hl.color, alpha * 0.42);
    ctx.shadowBlur = Math.max(4, Math.round(8 * scale));
    traceCorners();
    ctx.strokeStyle = hexToRgba(hl.color, alpha * 0.96);
    ctx.lineWidth = sw + 0.4;
    ctx.stroke();
  } else if (hl.style === 'lift') {
    ctx.shadowColor = `rgba(2,6,23,${(alpha * 0.36).toFixed(3)})`;
    ctx.shadowBlur = Math.max(12, Math.round(20 * scale));
    ctx.shadowOffsetY = Math.max(3, Math.round(5 * scale));
    drawRoundedRect(ctx, rx, ry, rw, rh, boxR);
    ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.55).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, 1.2 * scale);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    drawRoundedRect(ctx, rx - 1, ry - 1, rw + 2, rh + 2, boxR + 1);
    ctx.strokeStyle = hexToRgba(hl.color, alpha * 0.65);
    ctx.lineWidth = Math.max(1, sw * 0.75);
    ctx.stroke();
  } else {
    drawRoundedRect(ctx, rx, ry, rw, rh, boxR);
    ctx.fillStyle = hexToRgba(hl.color, alpha * 0.06);
    ctx.fill();
    ctx.strokeStyle = hexToRgba(hl.color, alpha * 0.94);
    ctx.lineWidth = sw;
    ctx.stroke();
  }
  ctx.restore();
}

function drawFloatingCallout(ctx, scene, tr, vpX, vpY, vpW, vpH, alpha, cfg = {}) {
  const titleText = String(scene.calloutTitle || scene.label || '').slice(0, 64);
  const bodyText = String(scene.calloutBody || scene.note || '').slice(0, 120);
  const scale = Math.max(0.62, vpW / 1280);
  const baseFont = Number(cfg.fontSize) || 13;
  const titleSize = Math.round((baseFont + 1) * scale);
  const bodySize = Math.round(Math.max(10, baseFont - 1) * scale);
  const padX = Math.round(14 * scale);
  const padY = Math.round(10 * scale);
  const maxCardW = Math.min(Math.round((Number(cfg.maxWidth) || 320) * scale), vpW - 24);
  const accent = cfg.accentColor || '#3b82f6';
  const isLight = cfg.theme === 'light-frosted';
  const isAccent = cfg.theme === 'accent';

  ctx.save();
  ctx.globalAlpha = Math.min(1, alpha * 1.15);
  ctx.font = `650 ${titleSize}px ui-sans-serif, system-ui, sans-serif`;
  const titleW = typeof ctx.measureText === 'function' ? ctx.measureText(titleText).width : titleText.length * titleSize * 0.56;
  ctx.font = `400 ${bodySize}px ui-sans-serif, system-ui, sans-serif`;
  const bodyW = bodyText && typeof ctx.measureText === 'function' ? ctx.measureText(bodyText).width : bodyText.length * bodySize * 0.54;

  const badgeW = Math.round(24 * scale);
  const cardW = Math.min(maxCardW, Math.max(Math.round(148 * scale), Math.ceil(Math.max(titleW + badgeW + 12, bodyW)) + padX * 2));
  const cardH = Math.round(padY * 2 + titleSize * 1.35 + (bodyText ? bodySize * 1.45 + 4 : 0));

  const targetCx = vpX + (tr.x + tr.w / 2) * vpW;
  const targetCy = vpY + (tr.y + tr.h / 2) * vpH;
  const targetLeft = vpX + tr.x * vpW;
  const targetRight = vpX + (tr.x + tr.w) * vpW;
  const targetTop = vpY + tr.y * vpH;
  const targetBot = vpY + (tr.y + tr.h) * vpH;
  const gap = Math.round(16 * scale);
  const margin = 12;
  const safeBottomY = vpY + vpH - Math.round(68 * scale);

  const rawPlacement = cfg.placement || 'auto';
  let chosenDir = rawPlacement;
  if (rawPlacement === 'auto') {
    const spaceBelow = safeBottomY - (targetBot + gap);
    const spaceAbove = (targetTop - gap) - (vpY + margin);
    const spaceRight = (vpX + vpW - margin) - (targetRight + gap);
    const spaceLeft = (targetLeft - gap) - (vpX + margin);
    if (spaceBelow >= cardH) chosenDir = 'bottom';
    else if (spaceAbove >= cardH) chosenDir = 'top';
    else if (spaceRight >= cardW) chosenDir = 'right';
    else if (spaceLeft >= cardW) chosenDir = 'left';
    else chosenDir = spaceAbove > spaceBelow ? 'top' : 'bottom';
  }

  let cardX;
  let cardY;
  if (chosenDir === 'left') {
    cardX = targetLeft - gap - cardW;
    cardY = targetCy - cardH / 2;
  } else if (chosenDir === 'right') {
    cardX = targetRight + gap;
    cardY = targetCy - cardH / 2;
  } else if (chosenDir === 'top') {
    cardX = targetCx - cardW / 2;
    cardY = targetTop - gap - cardH;
  } else {
    chosenDir = 'bottom';
    cardX = targetCx - cardW / 2;
    cardY = targetBot + gap;
  }
  cardX = Math.max(vpX + margin, Math.min(vpX + vpW - cardW - margin, cardX));
  cardY = Math.max(vpY + 10, Math.min(vpY + vpH - cardH - 10, cardY));

  const fillBg = isLight ? 'rgba(255,255,255,0.96)' : isAccent ? hexToRgba(accent, 0.94) : 'rgba(20,22,28,0.94)';
  const strokeCol = isLight ? 'rgba(17,19,24,0.12)' : isAccent ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.14)';

  ctx.shadowColor = isLight ? 'rgba(17,19,24,0.18)' : 'rgba(2,6,23,0.52)';
  ctx.shadowBlur = Math.round(22 * scale);
  ctx.shadowOffsetY = Math.round(7 * scale);
  ctx.fillStyle = fillBg;
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, Math.round(11 * scale));
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Directional pointer caret anchored toward the highlighted target box.
  const arrowSz = Math.round(7 * scale);
  ctx.beginPath();
  if (chosenDir === 'bottom') {
    const ax = Math.max(cardX + 16, Math.min(cardX + cardW - 16, targetCx));
    ctx.moveTo(ax - arrowSz, cardY + 0.5);
    ctx.lineTo(ax, cardY - arrowSz);
    ctx.lineTo(ax + arrowSz, cardY + 0.5);
  } else if (chosenDir === 'top') {
    const ax = Math.max(cardX + 16, Math.min(cardX + cardW - 16, targetCx));
    ctx.moveTo(ax - arrowSz, cardY + cardH - 0.5);
    ctx.lineTo(ax, cardY + cardH + arrowSz);
    ctx.lineTo(ax + arrowSz, cardY + cardH - 0.5);
  } else if (chosenDir === 'right') {
    const ay = Math.max(cardY + 14, Math.min(cardY + cardH - 14, targetCy));
    ctx.moveTo(cardX + 0.5, ay - arrowSz);
    ctx.lineTo(cardX - arrowSz, ay);
    ctx.lineTo(cardX + 0.5, ay + arrowSz);
  } else {
    const ay = Math.max(cardY + 14, Math.min(cardY + cardH - 14, targetCy));
    ctx.moveTo(cardX + cardW - 0.5, ay - arrowSz);
    ctx.lineTo(cardX + cardW + arrowSz, ay);
    ctx.lineTo(cardX + cardW - 0.5, ay + arrowSz);
  }
  ctx.closePath();
  ctx.fillStyle = fillBg;
  ctx.fill();
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Step badge
  const bx = cardX + padX;
  const by = cardY + padY + Math.round(titleSize * 0.12);
  ctx.fillStyle = isAccent ? '#111318' : accent;
  drawRoundedRect(ctx, bx, by, Math.round(20 * scale), Math.round(18 * scale), Math.round(9 * scale));
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.max(9, Math.round(10.5 * scale))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(scene.index + 1), bx + Math.round(10 * scale), by + Math.round(9 * scale));

  // Title
  ctx.fillStyle = isLight ? '#111318' : '#f8fafc';
  ctx.font = `650 ${titleSize}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleText, bx + badgeW + 4, by + Math.round(9 * scale));

  // Body
  if (bodyText) {
    ctx.fillStyle = isLight ? 'rgba(51,65,85,0.9)' : isAccent ? 'rgba(255,255,255,0.9)' : 'rgba(203,213,225,0.86)';
    ctx.font = `400 ${bodySize}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillText(bodyText.slice(0, 48), cardX + padX, cardY + padY + titleSize * 1.45 + bodySize * 0.55);
  }
  ctx.restore();
}

function drawCraftedCursor(ctx, x, y, { size = 24, gesture = 'arrow', scale = 1, tiltDeg = 0, style = null }) {
  const fill = style?.fillColor || '#0f172a';
  const stroke = style?.strokeColor || '#ffffff';
  const clickCol = style?.clickColor || '#0284c7';
  const shape = style?.shape || 'classic';

  ctx.save();
  ctx.translate(x, y);
  if (tiltDeg && shape !== 'dot') ctx.rotate((tiltDeg * Math.PI) / 180);
  if (scale !== 1) ctx.scale(scale, scale);

  const isHover = gesture === 'hover-hand' || gesture === 'hover-text';
  const isClick = gesture === 'click-hand' || gesture === 'click-text';
  ctx.shadowColor = style?.glow ? hexToRgba(clickCol, 0.52) : isClick ? 'rgba(2,6,23,0.34)' : 'rgba(2,6,23,0.48)';
  ctx.shadowBlur = style?.glow ? Math.max(10, size * 0.55) : isHover ? Math.max(8, size * 0.42) : Math.max(4, size * 0.24);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = isHover ? Math.max(3, size * 0.18) : Math.max(1, size * 0.08);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const s = size;
  if (shape === 'dot') {
    const r = isClick ? s * 0.34 : isHover ? s * 0.44 : s * 0.36;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = isClick ? clickCol : hexToRgba(fill, 0.85);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2, s * 0.1);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (shape === 'ring') {
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, isClick ? s * 0.36 : s * 0.46, 0, Math.PI * 2);
    ctx.strokeStyle = hexToRgba(clickCol, isClick ? 0.95 : 0.72);
    ctx.lineWidth = Math.max(1.8, s * 0.085);
    ctx.stroke();
    ctx.restore();
  }

  if (gesture === 'hover-text' || gesture === 'click-text') {
    const h = s * 0.92;
    const cap = s * 0.24;
    if (gesture === 'click-text') {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.24, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(clickCol, 0.3);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(-cap, -h / 2);
    ctx.lineTo(cap, -h / 2);
    ctx.moveTo(0, -h / 2);
    ctx.lineTo(0, h / 2);
    ctx.moveTo(-cap, h / 2);
    ctx.lineTo(cap, h / 2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(4.2, s * 0.19);
    ctx.stroke();
    ctx.strokeStyle = gesture === 'click-text' ? clickCol : fill;
    ctx.lineWidth = Math.max(2, s * 0.09);
    ctx.stroke();
  } else if (gesture === 'click-hand') {
    ctx.save();
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.18, 0, Math.PI * 2);
    ctx.fillStyle = hexToRgba(clickCol, 0.45);
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.moveTo(0, s * 0.04);
    ctx.lineTo(s * 0.16, s * 0.06);
    ctx.lineTo(s * 0.2, s * 0.28);
    ctx.lineTo(s * 0.35, s * 0.25);
    ctx.lineTo(s * 0.5, s * 0.32);
    ctx.lineTo(s * 0.58, s * 0.44);
    ctx.lineTo(s * 0.54, s * 0.72);
    ctx.lineTo(s * 0.4, s * 0.86);
    ctx.lineTo(s * 0.1, s * 0.86);
    ctx.lineTo(-s * 0.1, s * 0.64);
    ctx.lineTo(-s * 0.16, s * 0.46);
    ctx.lineTo(-s * 0.04, s * 0.38);
    ctx.lineTo(s * 0.02, s * 0.44);
    ctx.lineTo(-s * 0.03, s * 0.1);
    ctx.closePath();
    ctx.fillStyle = clickCol;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2.2, s * 0.105);
    ctx.stroke();
    ctx.fill();
  } else if (gesture === 'hover-hand') {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(s * 0.15, s * 0.04);
    ctx.lineTo(s * 0.19, s * 0.38);
    ctx.lineTo(s * 0.34, s * 0.34);
    ctx.lineTo(s * 0.49, s * 0.39);
    ctx.lineTo(s * 0.62, s * 0.46);
    ctx.lineTo(s * 0.64, s * 0.74);
    ctx.lineTo(s * 0.48, s * 0.96);
    ctx.lineTo(s * 0.16, s * 0.96);
    ctx.lineTo(-s * 0.05, s * 0.72);
    ctx.lineTo(-s * 0.16, s * 0.52);
    ctx.lineTo(-s * 0.05, s * 0.43);
    ctx.lineTo(s * 0.04, s * 0.52);
    ctx.lineTo(0, s * 0.08);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2.1, s * 0.1);
    ctx.stroke();
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, s * 0.82);
    ctx.lineTo(s * 0.21, s * 0.64);
    ctx.lineTo(s * 0.36, s * 0.96);
    ctx.lineTo(s * 0.5, s * 0.9);
    ctx.lineTo(s * 0.36, s * 0.58);
    ctx.lineTo(s * 0.62, s * 0.56);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2, s * 0.095);
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

function drawCaptionOverlay(ctx, scene, width, height, bottomPad = 0, cap = {}) {
  const scale = Math.max(0.65, width / 1280);
  const padX = Math.max(10, Math.round(14 * scale));
  const fontSize = Math.max(11, Math.round((Number(cap.fontSize) || 13) * scale * 1.15));
  const barH = Math.max(28, Math.round(fontSize * 2.25));
  const margin = Math.max(12, Math.round(20 * scale));
  const badgeR = Math.round(barH * 0.32);
  const maxBarW = Math.min(width - margin * 2, Math.round((Number(cap.maxWidth) || 680) * scale));

  ctx.save();
  ctx.font = `${cap.fontWeight || 600} ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
  const rawText = String(scene.label || '');
  const measured = typeof ctx.measureText === 'function' ? ctx.measureText(rawText).width : rawText.length * fontSize * 0.6;
  const w = Math.min(maxBarW, Math.max(Math.round(140 * scale), Math.ceil(measured + badgeR * 2 + padX * 3)));

  const pos = cap.position || 'bottom-center';
  let x = (width - w) / 2;
  let y = height - margin - Math.round(bottomPad * 0.45) - barH;
  if (pos === 'top-center') {
    x = (width - w) / 2;
    y = margin + Math.round(bottomPad * 0.45);
  } else if (pos === 'top-left') {
    x = margin + Math.round(bottomPad * 0.4);
    y = margin + Math.round(bottomPad * 0.45);
  } else if (pos === 'top-right') {
    x = width - w - margin - Math.round(bottomPad * 0.4);
    y = margin + Math.round(bottomPad * 0.45);
  } else if (pos === 'bottom-left') {
    x = margin + Math.round(bottomPad * 0.4);
  } else if (pos === 'bottom-right') {
    x = width - w - margin - Math.round(bottomPad * 0.4);
  } else if (pos === 'custom') {
    x = Math.max(margin, Math.min(width - w - margin, ((Number(cap.customX) || 50) / 100) * width - w / 2));
    y = Math.max(margin, Math.min(height - barH - margin, ((Number(cap.customY) || 88) / 100) * height - barH / 2));
  }

  ctx.save();
  ctx.shadowColor = 'rgba(2,6,23,0.42)';
  ctx.shadowBlur = Math.round(18 * scale);
  ctx.shadowOffsetY = Math.round(5 * scale);
  ctx.fillStyle = hexToRgba(cap.bgColor || '#12141a', cap.bgOpacity ?? 0.86);
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, x, y, w, barH, Math.min(Number(cap.radius ?? 11) * scale, barH / 2));
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();
  ctx.restore();

  const bx = x + padX + badgeR;
  const by = y + barH / 2;
  ctx.beginPath();
  ctx.arc(bx, by, badgeR, 0, Math.PI * 2);
  ctx.fillStyle = '#3b82f6';
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.max(10, Math.round(fontSize * 0.82))}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String((scene.index ?? 0) + 1), bx, by + 0.5);

  const textX = bx + badgeR + Math.max(8, Math.round(padX * 0.7));
  const maxTextW = Math.max(40, x + w - padX - textX);
  ctx.fillStyle = cap.textColor || '#f1f5f9';
  ctx.font = `${cap.fontWeight || 600} ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let text = rawText;
  if (typeof ctx.measureText === 'function') {
    while (text.length > 4 && ctx.measureText(text).width > maxTextW) {
      text = `${text.slice(0, -2)}…`;
    }
  }
  ctx.fillText(text, textX, by + 0.5);
  ctx.restore();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Convenience: MP4 bytes -> Blob for download. */
export function mp4Blob(bytes) {
  return new Blob([bytes], { type: 'video/mp4' });
}
