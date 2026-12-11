import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { sampleTimelineState } from '../../core/motion-engine.js';
import { drawTimelineFrame } from '../../core/mp4-muxer.js';
import { dataUrlToBytes } from '../../core/storage.js';
import { resolveProjectAsset } from '../workspace.mjs';
import { EncoderRuntimeError, videoCodecArgs } from './hw-encoder.mjs';
import { createVideoFrameReader, createWebcamManager, drawSkiaCaptions, ensureSkiaFonts } from './overlay-skia.mjs';

async function bounded(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} exceeded ${timeoutMs}ms.`)), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function spawnVideoEncoder(output, audio, {
  inputFormat = 'rawvideo',
  inputCodec,
  width,
  height,
  fps,
  encoder = 'libx264',
  preset = 'master',
  ffmpeg = 'ffmpeg',
  segment = false,
  signal,
}) {
  const inputArgs = inputFormat === 'rawvideo'
    ? ['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0']
    : ['-f', 'image2pipe', ...(inputCodec ? ['-vcodec', inputCodec] : []), '-framerate', String(fps), '-i', 'pipe:0'];

  const args = [
    '-v', 'error', '-y',
    ...inputArgs,
    ...(audio ? ['-i', audio] : []),
    ...videoCodecArgs(encoder, { preset, width, height, fps, segment }),
    ...(audio ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
    ...(segment ? [] : ['-movflags', '+faststart']),
    output,
  ];

  const child = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  let failure = null;
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-6000); });
  child.stdin.on('error', (error) => { failure = error; });
  const completed = new Promise((resolve) => {
    child.on('error', (error) => { failure = error; resolve(-1); });
    child.on('close', resolve);
  });
  const abort = () => { try { child.kill(); } catch {} };
  signal?.addEventListener('abort', abort, { once: true });

  return {
    async write(bytes) {
      if (signal?.aborted) throw new Error('Render cancelled.');
      if (failure || child.exitCode !== null) {
        throw new EncoderRuntimeError(`Video encoder (${encoder}) stopped: ${stderr || failure?.message}`, { encoder, code: child.exitCode, stderr });
      }
      if (!child.stdin.write(bytes)) {
        await Promise.race([
          once(child.stdin, 'drain'),
          completed.then((code) => {
            throw new EncoderRuntimeError(`Video encoder (${encoder}) failed (${code}): ${stderr}`, { encoder, code, stderr });
          }),
        ]);
      }
    },
    async finish() {
      child.stdin.end();
      const code = await bounded(completed, 120000, 'Video encoding');
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) throw new Error('Render cancelled.');
      if (code !== 0 || failure) {
        throw new EncoderRuntimeError(`FFmpeg encoding failed (${code}): ${stderr || failure?.message}`, { encoder, code, stderr });
      }
    },
    kill() {
      try { child.stdin.destroy(); } catch {}
      try { child.kill(); } catch {}
      signal?.removeEventListener('abort', abort);
      return Promise.race([completed, new Promise((r) => setTimeout(r, 1500))]);
    },
  };
}

async function preloadSkiaFrames(safeFrames, timeline) {
  const loaded = {};
  for (const [key, dataUrl] of Object.entries(safeFrames || {})) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) continue;
    const bytes = dataUrlToBytes(dataUrl);
    loaded[key] = await loadImage(Buffer.from(bytes));
  }
  for (let i = 0; i < timeline.scenes.length; i += 1) {
    const id = timeline.scenes[i].id;
    if (loaded[id]) loaded[i] = loaded[id];
    if (loaded[`${id}:after`]) loaded[`${i}:after`] = loaded[`${id}:after`];
  }
  return loaded;
}

/**
 * Native Skia (@napi-rs/canvas) Fast Track renderer.
 * Renders capture-step and video-clip frames directly into raw RGBA piped to FFmpeg.
 */
export async function renderSkiaSegment({
  project,
  timeline,
  projectDir,
  safeFrames,
  startFrame,
  endFrame,
  fps,
  width,
  height,
  outputPath,
  audioPath = null,
  encoder = 'libx264',
  preset = 'master',
  ffmpeg = 'ffmpeg',
  segment = false,
  signal,
  onFrame,
}) {
  ensureSkiaFonts();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const loadedFrames = await preloadSkiaFrames(safeFrames, timeline);
  const clipReaders = new Map();
  const webcam = createWebcamManager(project, projectDir, {
    width, height, fps, ffmpeg, signal, resolveAsset: resolveProjectAsset,
  });
  const pipe = spawnVideoEncoder(outputPath, audioPath, {
    inputFormat: 'rawvideo', width, height, fps, encoder, preset, ffmpeg, segment, signal,
  });

  async function drawVideoClip(scene, sourceTime) {
    const playbackRate = scene.playbackRate || 1;
    const clipTimeMs = Math.max(0, (scene.trimStartMs || 0) + (sourceTime - scene.startMs) * playbackRate);
    const targetFrame = Math.max(0, Math.round((sourceTime - scene.startMs) * fps / 1000));
    let entry = clipReaders.get(scene.id);
    const file = resolveProjectAsset(projectDir, scene.src);

    if (!entry) {
      const reader = createVideoFrameReader(file, {
        width, height, fps, trimStartMs: clipTimeMs, playbackRate, fit: 'contain', ffmpeg, signal,
      });
      entry = { reader, baseFrame: targetFrame, lastBytes: null, file, playbackRate };
      clipReaders.set(scene.id, entry);
    }

    const currentExpected = entry.baseFrame + entry.reader.frameIndex - 1;
    if (entry.reader.frameIndex > 0 && (targetFrame < currentExpected || targetFrame - currentExpected > Math.max(15, fps))) {
      entry.reader.close();
      entry.reader = createVideoFrameReader(entry.file, {
        width, height, fps, trimStartMs: clipTimeMs, playbackRate: entry.playbackRate, fit: 'contain', ffmpeg, signal,
      });
      entry.baseFrame = targetFrame;
    }

    const steps = entry.reader.frameIndex === 0 ? 1 : Math.max(0, targetFrame - (entry.baseFrame + entry.reader.frameIndex - 1));
    for (let i = 0; i < steps; i += 1) {
      const bytes = await entry.reader.nextFrame();
      if (bytes) entry.lastBytes = bytes;
    }

    if (entry.lastBytes) {
      const img = new ImageData(new Uint8ClampedArray(entry.lastBytes.buffer, entry.lastBytes.byteOffset, entry.lastBytes.byteLength), width, height);
      ctx.putImageData(img, 0, 0);
    } else {
      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, 0, width, height);
    }
  }

  const total = endFrame - startFrame;
  const showLabels = !(project.tracks?.captions?.length);

  try {
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      if (signal?.aborted) throw new Error('Render cancelled.');
      const timeMs = (frame / fps) * 1000;
      const state = sampleTimelineState(timeline, timeMs);
      const sourceTime = state.sourceTimeMs ?? timeMs;
      const visual = project.tracks.visual[state.sceneIndex];
      const scene = { ...visual, startMs: state.scene.startMs, durationMs: state.scene.durationMs };

      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, 0, width, height);

      if (scene.type === 'capture-step') {
        drawTimelineFrame(ctx, timeline, loadedFrames, timeMs, width, height, { showLabels });
      } else if (scene.type === 'video-clip') {
        await drawVideoClip(scene, sourceTime);
      }

      if (webcam.hasTracks) {
        await webcam.draw(ctx, sourceTime, state);
      }

      if (project.tracks?.captions?.length) {
        drawSkiaCaptions(ctx, project, timeline, sourceTime, state, width, height);
      }

      await pipe.write(canvas.data());

      const done = frame - startFrame + 1;
      if (done % 15 === 0 || done === total) {
        onFrame?.(done, total);
      }
    }
    await pipe.finish();
  } finally {
    await Promise.allSettled([
      pipe.kill(),
      webcam.close(),
      ...[...clipReaders.values()].map((entry) => entry.reader.close()),
    ]);
    clipReaders.clear();
  }
}
