import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { atomicWrite, readProject, readProjectFrames, resolveProjectAsset } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { launchBrowser } from '../browser.mjs';
import { createAssetHost } from './asset-host.mjs';
import { mixProjectAudio } from './audio-mixer.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from './media.mjs';
import { outputTimeForSource } from '../../core/time-edits.js';
import { renderProjectWithCards } from '../../core/render-project.js';
import { EncoderRuntimeError, resolveEncoder, videoCodecArgs } from './hw-encoder.mjs';
import { planRenderSegments, resolveRenderConfig } from './planner.mjs';
import { renderSkiaSegment } from './skia-renderer.mjs';
import { renderDomSegment, runWithConcurrency } from './dom-workers.mjs';

export { renderProjectWithCards } from '../../core/render-project.js';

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

export async function openStage(projectPath, options = {}) {
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const project = options.titleCards === false ? createProject(original.project) : renderProjectWithCards(original.project);
  const safe = await prepareExportFrames(project, readProjectFrames(original), {
    renderFrame: renderRedactedFrame,
    transformAll: true,
    checkCancelled: () => { if (options.signal?.aborted) throw new Error('Render cancelled.'); },
  });
  const host = await createAssetHost({ ...original, project }, safe.frames);
  let browser;
  try {
    browser = await launchBrowser({ ...options, render: true });
    const width = Math.round(options.width || project.canvas.width), height = Math.round(options.height || project.canvas.height);
    if (width < 2 || height < 2 || width > 7680 || height > 7680 || width * height > 34000000) throw new Error('Invalid render dimensions.');
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    const blockedRequests = [], errors = [];
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(host.baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      blockedRequests.push(new URL(url).origin);
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(host.stageUrl, { waitUntil: 'load', timeout: 15000 });
    const initialized = await bounded(
      page.evaluate((input) => window.__CV_STAGE__.init(input), { project: safe.session, frames: safe.frames, baseUrl: host.baseUrl, width, height }),
      15000,
      'Stage initialization',
    );
    return {
      page, browser, context, host, project, projectDir: original.projectDir, width, height, durationMs: initialized.durationMs, blockedRequests, errors,
      async seek(timeMs, frameIndex = Math.round(timeMs * project.canvas.fps / 1000), audioEnergy = 0) {
        if (options.signal?.aborted) throw new Error('Render cancelled.');
        await bounded(page.evaluate((t) => window.__CV_STAGE__.prepare(t), timeMs), 12000, 'Scene initialization');
        const result = await bounded(
          page.evaluate(({ timeMs, frameIndex, audioEnergy }) => window.__CV_STAGE__.seek(timeMs, frameIndex, audioEnergy), { timeMs, frameIndex, audioEnergy }),
          options.frameTimeoutMs || 2000,
          'Stage frame',
        );
        if (errors.length) throw new Error(`Scene script failed: ${errors[0]}`);
        return result;
      },
      async screenshot() { return bounded(page.screenshot({ type: 'png', animations: 'allow' }), 3000, 'Frame capture'); },
      async close() {
        try {
          await bounded(browser.close(), 8000, 'Browser shutdown').catch(() => { try { browser.process?.()?.kill?.(); } catch {} });
        } finally {
          await host.close();
        }
      },
    };
  } catch (error) {
    if (browser) await browser.close();
    await host.close();
    throw error;
  }
}

export async function renderSceneKeyframes(projectPath, { sceneId, progress = [0.15, 0.5, 0.85], outputDir, ...options } = {}) {
  const stage = await openStage(projectPath, options), timeline = buildTimeline(stage.project), scene = sceneId && timeline.scenes.find((item) => item.id === sceneId);
  if (sceneId && !scene) { await stage.close(); throw new Error('Scene not found.'); }
  try {
    const images = [];
    for (const value of progress) {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Keyframe progress must be between 0 and 1.');
      const sourceTime = (scene?.startMs || 0) + value * (scene ? scene.durationMs + scene.holdMs : stage.durationMs);
      const timeMs = scene ? outputTimeForSource(sourceTime, timeline.cuts) : sourceTime;
      await stage.seek(Math.min(stage.durationMs - 0.001, timeMs));
      const bytes = await stage.screenshot();
      const file = join(outputDir || resolveProjectAsset(stage.projectDir, 'exports'), `keyframe_${sceneId || 'project'}_${Math.round(value * 100)}_${randomUUID().slice(0, 8)}.png`);
      atomicWrite(file, bytes);
      images.push({ progress: value, timeMs, path: file, mimeType: 'image/png', bytes });
    }
    return { images, blockedRequests: stage.blockedRequests, durationMs: stage.durationMs };
  } finally {
    await stage.close();
  }
}

function energyEnvelope(samples, channels = 2) {
  const stride = 960 * channels, energy = [];
  for (let start = 0; start < samples.length; start += stride) {
    let power = 0, count = 0;
    for (let i = start; i < Math.min(samples.length, start + stride); i += channels) { power += samples[i] ** 2; count++; }
    energy.push(Math.min(1, Math.sqrt(power / Math.max(1, count)) * 4));
  }
  return energy;
}

function removeIfExists(file) {
  try { if (file && existsSync(file)) unlinkSync(file); } catch { /* Best-effort cleanup. */ }
}

function concatLine(filePath) {
  const normalized = resolve(filePath).replaceAll('\\', '/').replaceAll("'", "'\\''");
  return `file '${normalized}'`;
}

async function concatSegments(segmentFiles, audioPath, outputPath, { ffmpeg = 'ffmpeg', fps, width, height, encoder, preset, signal }) {
  const listPath = join(dirname(outputPath), `.concat_${randomUUID()}.txt`);
  writeFileSync(listPath, `${segmentFiles.map(concatLine).join('\n')}\n`, 'utf8');
  try {
    try {
      await runMediaCommand(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'concat', '-safe', '0', '-i', listPath,
        ...(audioPath ? ['-i', audioPath] : []),
        '-map', '0:v:0',
        ...(audioPath ? ['-map', '1:a:0'] : []),
        '-c:v', 'copy',
        ...(audioPath ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
        '-movflags', '+faststart',
        outputPath,
      ], { signal, timeoutMs: 180000 });
    } catch (error) {
      if (signal?.aborted) throw new Error('Render cancelled.');
      // Re-encode fallback if stream parameters ever diverged across segments.
      await runMediaCommand(ffmpeg, [
        '-v', 'error', '-y',
        '-f', 'concat', '-safe', '0', '-i', listPath,
        ...(audioPath ? ['-i', audioPath] : []),
        '-map', '0:v:0',
        ...(audioPath ? ['-map', '1:a:0'] : []),
        ...videoCodecArgs(encoder, { preset, width, height, fps, segment: false }),
        ...(audioPath ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']),
        '-movflags', '+faststart',
        outputPath,
      ], { signal, timeoutMs: 300000 });
    }
  } finally {
    removeIfExists(listPath);
  }
}

export async function renderVideo(projectPath, options = {}) {
  const start = Date.now();
  const ffmpeg = options.ffmpeg || defaultFfmpegBinary();
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const project = options.titleCards === false ? createProject(original.project) : renderProjectWithCards(original.project);
  const config = resolveRenderConfig(project, options);
  const { width, height, fps, preset, pipeline, maxWorkers } = config;

  if (width < 2 || height < 2 || width > 7680 || height > 7680 || width * height > 34000000) {
    throw new Error('Invalid render dimensions.');
  }
  const timeline = buildTimeline(project);
  const frameCount = Math.ceil((timeline.totalMs / 1000) * fps);
  const durationMs = (frameCount / fps) * 1000;
  if (![24, 25, 30, 50, 60].includes(fps) || !frameCount || durationMs > 30 * 60 * 1000 || width % 2 || height % 2) {
    throw new Error('Render requires an even frame size, supported fps, and a duration under 30 minutes.');
  }
  if (options.signal?.aborted) throw new Error('Render cancelled.');

  const safe = await prepareExportFrames(project, readProjectFrames(original), {
    renderFrame: renderRedactedFrame,
    transformAll: true,
    checkCancelled: () => { if (options.signal?.aborted) throw new Error('Render cancelled.'); },
  });
  const safeTimeline = buildTimeline(safe.session);

  const outputPath = resolve(options.outputPath || resolveProjectAsset(original.projectDir, `exports/video_${randomUUID().slice(0, 8)}.mp4`));
  mkdirSync(dirname(outputPath), { recursive: true });
  const temporary = join(dirname(outputPath), `.render_${randomUUID()}.mp4`);

  const mix = options.audio === false
    ? null
    : await mixProjectAudio({ project: safe.session, projectDir: original.projectDir }, { ...options, durationMs, outputPath: undefined, includeSamples: true });
  const energy = mix ? energyEnvelope(mix.samples) : [];

  const plan = planRenderSegments(safe.session, safeTimeline, { fps, frameCount, pipeline, maxWorkers, preset });
  let activeEncoder = await resolveEncoder(options.encoder, { ffmpeg, signal: options.signal });
  const hasDom = plan.segments.some((seg) => seg.track === 'dom');
  let host = null;
  let blockedRequests = [];

  async function executePipeline(encoderName) {
    const segTemps = [];
    const doneBySeg = new Array(plan.segments.length).fill(0);
    let lastReported = 0;
    const attemptStart = Date.now();
    const localBlocked = [];

    const report = (segIndex, done) => {
      doneBySeg[segIndex] = done;
      const totalDone = doneBySeg.reduce((sum, n) => sum + n, 0);
      if (totalDone < lastReported) return;
      lastReported = totalDone;
      const elapsedSec = Math.max(0.05, (Date.now() - attemptStart) / 1000);
      options.onProgress?.({
        frame: totalDone,
        frameCount,
        progress: totalDone / frameCount,
        pipeline: plan.mode,
        encoder: encoderName,
        preset,
        fpsMeasured: Math.round((totalDone / elapsedSec) * 10) / 10,
      });
    };

    try {
      if (plan.segments.length === 1) {
        const seg = plan.segments[0];
        if (seg.track === 'skia') {
          await renderSkiaSegment({
            project: safe.session,
            timeline: safeTimeline,
            projectDir: original.projectDir,
            safeFrames: safe.frames,
            startFrame: seg.startFrame,
            endFrame: seg.endFrame,
            fps,
            width,
            height,
            outputPath: temporary,
            audioPath: mix?.outputPath || null,
            encoder: encoderName,
            preset,
            ffmpeg,
            segment: false,
            signal: options.signal,
            onFrame: (done) => report(0, done),
          });
        } else {
          if (!host) host = await createAssetHost({ ...original, project: safe.session }, safe.frames);
          const res = await renderDomSegment({
            host,
            project: safe.session,
            timeline: safeTimeline,
            safeFrames: safe.frames,
            startFrame: seg.startFrame,
            endFrame: seg.endFrame,
            fps,
            width,
            height,
            outputPath: temporary,
            audioPath: mix?.outputPath || null,
            encoder: encoderName,
            preset,
            ffmpeg,
            segment: false,
            energy,
            frameTimeoutMs: options.frameTimeoutMs || 2000,
            browserOptions: options,
            signal: options.signal,
            onFrame: (done) => report(0, done),
          });
          localBlocked.push(...res.blockedRequests);
        }
        return localBlocked;
      }

      if (hasDom && !host) {
        host = await createAssetHost({ ...original, project: safe.session }, safe.frames);
      }

      const segmentPaths = plan.segments.map((seg) => {
        const file = join(dirname(outputPath), `.seg_${randomUUID().slice(0, 8)}_${seg.index}.mp4`);
        segTemps.push(file);
        return file;
      });

      const skiaSegments = plan.segments.filter((s) => s.track === 'skia');
      const domSegments = plan.segments.filter((s) => s.track === 'dom');
      const groupController = new AbortController();
      const onOuterAbort = () => groupController.abort();
      options.signal?.addEventListener('abort', onOuterAbort, { once: true });
      if (options.signal?.aborted) groupController.abort();

      try {
        const runSkia = async () => {
          for (const seg of skiaSegments) {
            if (groupController.signal.aborted) throw new Error('Render cancelled.');
            await renderSkiaSegment({
              project: safe.session,
              timeline: safeTimeline,
              projectDir: original.projectDir,
              safeFrames: safe.frames,
              startFrame: seg.startFrame,
              endFrame: seg.endFrame,
              fps,
              width,
              height,
              outputPath: segmentPaths[seg.index],
              audioPath: null,
              encoder: encoderName,
              preset,
              ffmpeg,
              segment: true,
              signal: groupController.signal,
              onFrame: (done) => report(seg.index, done),
            });
          }
        };

        const runDom = async () => {
          if (!domSegments.length) return;
          const results = await runWithConcurrency(
            domSegments,
            plan.workerCount,
            async (seg, _idx, workerSignal) => renderDomSegment({
              host,
              project: safe.session,
              timeline: safeTimeline,
              safeFrames: safe.frames,
              startFrame: seg.startFrame,
              endFrame: seg.endFrame,
              fps,
              width,
              height,
              outputPath: segmentPaths[seg.index],
              audioPath: null,
              encoder: encoderName,
              preset,
              ffmpeg,
              segment: true,
              energy,
              frameTimeoutMs: options.frameTimeoutMs || (plan.workerCount > 1 ? 5000 : 2000),
              browserOptions: options,
              signal: workerSignal,
              onFrame: (done) => report(seg.index, done),
            }),
            groupController.signal,
          );
          for (const res of results) if (res?.blockedRequests) localBlocked.push(...res.blockedRequests);
        };

        const settled = await Promise.allSettled([
          runSkia().catch((err) => { groupController.abort(); throw err; }),
          runDom().catch((err) => { groupController.abort(); throw err; }),
        ]);
        const rejected = settled.find((item) => item.status === 'rejected');
        if (rejected) throw rejected.reason;
      } finally {
        options.signal?.removeEventListener('abort', onOuterAbort);
      }

      if (options.signal?.aborted) throw new Error('Render cancelled.');
      await concatSegments(segmentPaths, mix?.outputPath || null, temporary, {
        ffmpeg, fps, width, height, encoder: encoderName, preset, signal: options.signal,
      });
      return localBlocked;
    } finally {
      for (const file of segTemps) removeIfExists(file);
    }
  }

  try {
    try {
      blockedRequests = await executePipeline(activeEncoder);
    } catch (error) {
      if (activeEncoder !== 'libx264' && error instanceof EncoderRuntimeError && !options.signal?.aborted) {
        const failedEncoder = activeEncoder;
        activeEncoder = 'libx264';
        removeIfExists(temporary);
        options.onProgress?.({
          phase: 'encoder-fallback',
          from: failedEncoder,
          to: 'libx264',
          frame: 0,
          frameCount,
          progress: 0,
          pipeline: plan.mode,
          encoder: activeEncoder,
          preset,
        });
        blockedRequests = await executePipeline(activeEncoder);
      } else {
        throw error;
      }
    }

    const measured = await probeMedia(temporary, options);
    const video = measured.streams.find((stream) => stream.codec_type === 'video');
    if (Number(video?.nb_frames) !== frameCount || (mix && !measured.streams.some((stream) => stream.codec_type === 'audio'))) {
      throw new Error(`Encoded video failed frame/track verification (expected ${frameCount}, got ${video?.nb_frames}).`);
    }
    renameSync(temporary, outputPath);
    return {
      outputPath,
      durationMs: measured.durationMs,
      fps,
      frameCount,
      width,
      height,
      elapsedMs: Date.now() - start,
      hasAudio: Boolean(mix),
      audio: mix ? { normalizedVoices: mix.normalizedVoices, sfxEvents: mix.sfxEvents, limiterGain: mix.limiterGain } : null,
      blockedRequests,
      pipeline: plan.mode,
      encoder: activeEncoder,
      preset,
      segments: plan.segments.length,
    };
  } finally {
    if (host) await host.close().catch(() => {});
    removeIfExists(temporary);
  }
}
