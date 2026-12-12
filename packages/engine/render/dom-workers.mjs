import { drawReviewMark } from './review-mark.mjs';
import { launchBrowser } from '../browser.mjs';
import { sampleTimelineState } from '../../core/motion-engine.js';
import { spawnVideoEncoder } from './skia-renderer.mjs';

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

/**
 * Renders a contiguous frame range [startFrame, endFrame) through a headless Chromium
 * page using CDP Page.captureScreenshot and pipes directly into FFmpeg.
 */
export async function renderDomSegment({
  host,
  project,
  timeline,
  safeFrames,
  watermark,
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
  energy = [],
  runtimeMeta = {},
  frameTimeoutMs = 2000,
  browserOptions = {},
  signal,
  onFrame,
}) {
  if (signal?.aborted) throw new Error('Render cancelled.');
  const useJpeg = preset === 'draft';
  let browser = null;
  let pipe = null;
  const blockedRequests = [];
  const errors = [];

  const onAbort = () => {
    pipe?.kill();
    browser?.close().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    browser = await launchBrowser({ ...browserOptions, render: true });
    if (signal?.aborted) throw new Error('Render cancelled.');
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url.startsWith(host.baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      try { blockedRequests.push(new URL(url).origin); } catch { blockedRequests.push(url); }
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(host.stageUrl, { waitUntil: 'load', timeout: 15000 });
    await bounded(
      page.evaluate((input) => window.__CV_STAGE__.init(input), { project, frames: safeFrames, baseUrl: host.baseUrl, width, height, runtimeMeta }),
      15000,
      'Stage initialization',
    );
    if (watermark) await page.evaluate(drawReviewMark, { label: watermark, width, height });
    const cdp = await context.newCDPSession(page);

    pipe = spawnVideoEncoder(outputPath, audioPath, {
      inputFormat: 'image2pipe',
      inputCodec: useJpeg ? 'mjpeg' : 'png',
      width,
      height,
      fps,
      encoder,
      preset,
      ffmpeg,
      segment,
      signal,
    });

    const total = endFrame - startFrame;
    const captureOpts = useJpeg
      ? { format: 'jpeg', quality: 90, fromSurface: true }
      : { format: 'png', fromSurface: true };

    let preparedSceneIdx = -1;
    for (let frame = startFrame; frame < endFrame; frame += 1) {
      if (signal?.aborted) throw new Error('Render cancelled.');
      const timeMs = (frame / fps) * 1000;
      const audioEnergy = energy[Math.floor(timeMs / 20)] || 0;
      const sceneIdx = timeline ? sampleTimelineState(timeline, timeMs).sceneIndex : -2;
      if (sceneIdx !== preparedSceneIdx) {
        await bounded(page.evaluate((t) => window.__CV_STAGE__.prepare(t), timeMs), 12000, 'Scene initialization');
        preparedSceneIdx = sceneIdx;
      }
      await bounded(
        page.evaluate(({ t, f, e }) => window.__CV_STAGE__.seek(t, f, e, false, true), { t: timeMs, f: frame, e: audioEnergy }),
        frameTimeoutMs,
        'Stage frame',
      );
      if (errors.length) throw new Error(`Scene script failed: ${errors[0]}`);
      const shot = await bounded(cdp.send('Page.captureScreenshot', captureOpts), 4000, 'Frame capture');
      await pipe.write(Buffer.from(shot.data, 'base64'));

      const done = frame - startFrame + 1;
      if (done % 15 === 0 || done === total) {
        onFrame?.(done, total);
      }
    }

    await pipe.finish();
    return { blockedRequests };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await Promise.allSettled([
      pipe?.kill(),
      browser ? bounded(browser.close(), 8000, 'Browser shutdown').catch(() => { try { browser.process?.()?.kill?.(); } catch {} }) : null,
    ]);
  }
}

/**
 * Runs a list of async segment jobs with bounded concurrency and fail-fast cancellation.
 */
export async function runWithConcurrency(items, concurrency, fn, signal) {
  const results = new Array(items.length);
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  let firstError = null;
  const localController = new AbortController();
  const onParentAbort = () => localController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  if (signal?.aborted) localController.abort();

  async function worker() {
    while (true) {
      if (firstError || localController.signal.aborted) return;
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        results[idx] = await fn(items[idx], idx, localController.signal);
      } catch (error) {
        if (!firstError) {
          firstError = error;
          localController.abort();
        }
        return;
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: limit }, () => worker()));
    if (firstError) throw firstError;
    if (signal?.aborted) throw new Error('Render cancelled.');
    return results;
  } finally {
    signal?.removeEventListener('abort', onParentAbort);
  }
}
