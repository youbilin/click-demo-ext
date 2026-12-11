import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export function defaultFfmpegBinary() {
  return process.env.CLICKVIDEO_FFMPEG_PATH?.trim() || 'ffmpeg';
}

export function defaultFfprobeBinary() {
  return process.env.CLICKVIDEO_FFPROBE_PATH?.trim() || 'ffprobe';
}

export function detectMediaBinaries() {
  const ffmpeg = defaultFfmpegBinary();
  const ffprobe = defaultFfprobeBinary();
  const hasFfmpeg = spawnSync(ffmpeg, ['-version'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }).status === 0;
  const hasFfprobe = spawnSync(ffprobe, ['-version'], { windowsHide: true, stdio: 'ignore', timeout: 3000 }).status === 0;
  return { ffmpeg: { available: hasFfmpeg, path: ffmpeg }, ffprobe: { available: hasFfprobe, path: ffprobe } };
}

/** No shell interpolation; cancellation, output limits and encoder errors are explicit. */
export function runMediaCommand(binary, args, { input, signal, timeoutMs = 120000, maxBytes = 128 * 1024 * 1024 } = {}) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const chunks = []; let bytes = 0, stderr = '', settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolveResult(value); };
    const abort = () => { child.kill(); finish(new Error(signal?.aborted ? 'Operation cancelled.' : 'Media operation timed out.')); };
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    child.on('error', () => finish(new Error(`Cannot start ${binary}. Install it or configure its path.`)));
    child.stdout.on('data', (chunk) => { bytes += chunk.length; if (bytes > maxBytes) { child.kill(); finish(new Error('Media output exceeds the configured memory limit.')); } else chunks.push(chunk); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-16000); });
    child.stdin.on('error', () => {});
    child.on('close', (code) => finish(code === 0 ? null : new Error(`${binary} failed (${code}): ${stderr.slice(-3000)}`), { stdout: Buffer.concat(chunks), stderr }));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

export async function probeMedia(file, options = {}) {
  const { stdout } = await runMediaCommand(options.ffprobe || defaultFfprobeBinary(), ['-v', 'error', '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,duration,width,height,sample_rate,channels,nb_frames,avg_frame_rate,r_frame_rate', '-of', 'json', resolve(file)], options);
  const data = JSON.parse(stdout.toString());
  const duration = Math.max(Number(data.format?.duration) || 0, ...(data.streams || []).map((stream) => Number(stream.duration) || 0));
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('The media has no valid measured duration.');
  return { durationMs: Math.round(duration * 1000), streams: data.streams || [] };
}

export async function decodeAudio(file, { sampleRate = 48000, channels = 1, ...options } = {}) {
  const { stdout } = await runMediaCommand(options.ffmpeg || defaultFfmpegBinary(), ['-v', 'error', '-i', resolve(file), '-vn', '-ac', String(channels), '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1'], options);
  const data = new DataView(stdout.buffer, stdout.byteOffset, stdout.byteLength);
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  for (let i = 0; i < samples.length; i++) samples[i] = data.getFloat32(i * 4, true);
  return { samples, sampleRate, channels, durationMs: samples.length / channels / sampleRate * 1000 };
}

export function pcmToWav(samples, sampleRate = 48000, channels = 1) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24); out.writeUInt32LE(sampleRate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * (samples[i] < 0 ? 32768 : 32767)), 44 + i * 2);
  return out;
}

export async function muxAudio(videoFile, audioFile, outputFile, options = {}) {
  if ([resolve(videoFile), resolve(audioFile)].includes(resolve(outputFile))) throw new Error('The output must not overwrite source media.');
  await runMediaCommand(options.ffmpeg || defaultFfmpegBinary(), ['-v', 'error', '-y', '-i', resolve(videoFile), '-i', resolve(audioFile),
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', resolve(outputFile)], options);
  const info = await probeMedia(outputFile, options);
  if (!info.streams.some((stream) => stream.codec_type === 'audio')) throw new Error('The exported MP4 is missing audio.');
  return { outputPath: resolve(outputFile), ...info };
}
