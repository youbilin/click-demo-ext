import { spawn } from 'node:child_process';
import { defaultFfmpegBinary } from './media.mjs';

export const SUPPORTED_ENCODERS = Object.freeze([
  'libx264',
  'h264_nvenc',
  'h264_qsv',
  'h264_amf',
  'h264_videotoolbox',
  'h264_vaapi',
]);

export class EncoderRuntimeError extends Error {
  constructor(message, { encoder, code, stderr } = {}) {
    super(message);
    this.name = 'EncoderRuntimeError';
    this.encoder = encoder;
    this.code = code;
    this.stderr = stderr;
  }
}

const probeCache = new Map();

export function clearEncoderCache() {
  probeCache.clear();
}

export function platformEncoders(platform = process.platform) {
  if (platform === 'win32') return ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'];
  if (platform === 'darwin') return ['h264_videotoolbox', 'libx264'];
  return ['h264_nvenc', 'h264_vaapi', 'libx264'];
}

export function testEncoder(encoder, { ffmpeg = defaultFfmpegBinary(), timeoutMs = 3000, signal } = {}) {
  if (!SUPPORTED_ENCODERS.includes(encoder)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const pixFmt = encoder === 'h264_qsv' || encoder === 'h264_vaapi' ? 'nv12' : 'yuv420p';
    const args = [
      '-v', 'error',
      '-f', 'lavfi',
      '-i', 'color=c=black:s=64x64:r=30:d=0.07',
      '-frames:v', '2',
      '-c:v', encoder,
      '-pix_fmt', pixFmt,
      '-f', 'null', '-',
    ];
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    let child;
    try {
      child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    } catch {
      return done(false);
    }
    const onAbort = () => { try { child.kill(); } catch {} done(false); };
    const timer = setTimeout(onAbort, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
  });
}

export async function probeHardwareEncoders({ ffmpeg = defaultFfmpegBinary(), platform = process.platform, force = false, listAll = false, timeoutMs = 3000, signal } = {}) {
  const key = `${ffmpeg}|${platform}|${listAll ? 'all' : 'first'}`;
  if (!force && probeCache.has(key)) return probeCache.get(key);
  const candidates = platformEncoders(platform);
  const available = [];
  let selected = 'libx264';
  for (const candidate of candidates) {
    if (signal?.aborted) throw new Error('Render cancelled.');
    if (candidate === 'libx264') {
      if (listAll || selected === 'libx264') {
        const ok = await testEncoder('libx264', { ffmpeg, timeoutMs, signal });
        if (ok) available.push('libx264');
      }
      continue;
    }
    const ok = await testEncoder(candidate, { ffmpeg, timeoutMs, signal });
    if (ok) {
      available.push(candidate);
      if (selected === 'libx264') selected = candidate;
      if (!listAll) break;
    }
  }
  if (!available.includes('libx264') && selected === 'libx264') available.push('libx264');
  const result = { selected, available, platform, probedAt: Date.now() };
  probeCache.set(key, result);
  return result;
}

export async function resolveEncoder(requested, options = {}) {
  const raw = requested && requested !== 'auto' ? requested : (process.env.CLICKVIDEO_ENCODER || 'auto');
  if (raw && raw !== 'auto') {
    if (!SUPPORTED_ENCODERS.includes(raw)) throw new Error('Unsupported video encoder.');
    return raw;
  }
  const probed = await probeHardwareEncoders(options);
  return probed.selected;
}

export function targetBitrate({ width = 1920, height = 1080, fps = 60, preset = 'master' } = {}) {
  const pixels = width * height;
  const baseMbps = pixels > 2400000 ? 22 : pixels > 1200000 ? 12 : 6;
  const fpsFactor = fps >= 50 ? 1 : 0.72;
  const presetFactor = preset === 'draft' ? 0.55 : 1;
  const mbps = Math.max(2, Math.round(baseMbps * fpsFactor * presetFactor));
  return { bitrate: `${mbps}M`, maxrate: `${Math.round(mbps * 1.5)}M`, bufsize: `${mbps * 2}M` };
}

export function videoCodecArgs(encoder, { preset = 'master', width = 1920, height = 1080, fps = 60, segment = false } = {}) {
  if (!SUPPORTED_ENCODERS.includes(encoder)) throw new Error('Unsupported video encoder.');
  const { bitrate, maxrate, bufsize } = targetBitrate({ width, height, fps, preset });
  const gop = Math.max(12, Math.round(fps));
  const colorFlags = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
  const segmentFlags = segment ? ['-g', String(gop), '-video_track_timescale', String(fps * 1000)] : ['-g', String(gop * 2)];
  switch (encoder) {
    case 'libx264':
      return [
        '-c:v', 'libx264',
        '-preset', preset === 'draft' ? 'ultrafast' : 'veryfast',
        '-crf', preset === 'draft' ? '23' : '18',
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        ...segmentFlags,
        ...colorFlags,
      ];
    case 'h264_nvenc':
      return [
        '-c:v', 'h264_nvenc',
        '-preset', preset === 'draft' ? 'p1' : 'p4',
        '-rc', 'vbr',
        '-cq', preset === 'draft' ? '24' : '19',
        '-b:v', bitrate,
        '-maxrate', maxrate,
        '-bufsize', bufsize,
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        ...segmentFlags,
        ...colorFlags,
      ];
    case 'h264_qsv':
      return [
        '-c:v', 'h264_qsv',
        '-preset', preset === 'draft' ? 'veryfast' : 'medium',
        '-b:v', bitrate,
        '-maxrate', maxrate,
        '-bufsize', bufsize,
        '-profile:v', 'high',
        '-pix_fmt', 'nv12',
        ...segmentFlags,
        ...colorFlags,
      ];
    case 'h264_amf':
      return [
        '-c:v', 'h264_amf',
        '-quality', preset === 'draft' ? 'speed' : 'balanced',
        '-b:v', bitrate,
        '-maxrate', maxrate,
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        ...segmentFlags,
        ...colorFlags,
      ];
    case 'h264_videotoolbox':
      return [
        '-c:v', 'h264_videotoolbox',
        '-b:v', bitrate,
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        ...segmentFlags,
        ...colorFlags,
      ];
    case 'h264_vaapi':
      return [
        '-c:v', 'h264_vaapi',
        '-b:v', bitrate,
        '-pix_fmt', 'nv12',
        ...segmentFlags,
        ...colorFlags,
      ];
    default:
      throw new Error('Unsupported video encoder.');
  }
}
