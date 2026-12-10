import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { atomicWrite, readProject, readProjectFrames, resolveProjectAsset } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { launchBrowser } from '../browser.mjs';
import { createAssetHost } from './asset-host.mjs';
import { mixProjectAudio } from './audio-mixer.mjs';
import { probeMedia } from './media.mjs';
import { outputTimeForSource } from '../../core/time-edits.js';

export function renderProjectWithCards(input) {
  const project = createProject(input), director = project.director || {}, introMs = director.intro?.enabled ? director.intro.durationMs || 1800 : 0;
  if (introMs) project.tracks.visual.unshift({ id: 'cv_virtual_intro', type: 'code-scene', virtualSkill: 'hero-title', durationMs: introMs,
    props: { title: director.intro.title || project.title, subtitle: director.intro.subtitle || '', badge: director.intro.badge || '' } });
  if (director.outro?.enabled) project.tracks.visual.push({ id: 'cv_virtual_outro', type: 'code-scene', virtualSkill: 'outro-cta', durationMs: director.outro.durationMs || 2200,
    props: { title: director.outro.title || project.title, subtitle: director.outro.subtitle || '', url: director.outro.ctaUrl || '' } });
  for (const voice of project.tracks.audio.voiceovers) voice.startMs = (voice.startMs || 0) + introMs;
  for (const cue of project.tracks.captions) { cue.startMs += introMs; cue.endMs += introMs; for (const word of cue.words || []) { word.startMs += introMs; word.endMs += introMs; } }
  for (const camera of project.tracks.camera) { camera.startMs += introMs; camera.endMs += introMs; for (const frame of camera.keyframes) frame.timeMs += introMs; }
  for (const track of project.tracks.webcam) { track.startMs += introMs; track.endMs += introMs; }
  if (introMs && director.timelineCuts) project.director.timelineCuts = director.timelineCuts.map((cut) => ({ ...cut, startMs: cut.startMs + introMs, endMs: cut.endMs + introMs }));
  return createProject(project);
}
async function bounded(promise, timeoutMs, label) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} exceeded ${timeoutMs}ms.`)), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}

export async function openStage(projectPath, options = {}) {
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const project = options.titleCards === false ? createProject(original.project) : renderProjectWithCards(original.project);
  const safe = await prepareExportFrames(project, readProjectFrames(original), { renderFrame: renderRedactedFrame, transformAll: true, checkCancelled: () => { if (options.signal?.aborted) throw new Error('Render cancelled.'); } });
  const host = await createAssetHost({ ...original, project }, safe.frames);
  let browser;
  try {
    browser = await launchBrowser({ ...options, render: true });
    const width = Math.round(options.width || project.canvas.width), height = Math.round(options.height || project.canvas.height);
    if (width < 2 || height < 2 || width > 7680 || height > 7680 || width * height > 34000000) throw new Error('Invalid render dimensions.');
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    const blockedRequests = [], errors = [];
    await context.route('**/*', (route) => { const url = route.request().url(); if (url.startsWith(host.baseUrl) || url.startsWith('data:') || url.startsWith('blob:')) return route.continue(); blockedRequests.push(new URL(url).origin); return route.abort('blockedbyclient'); });
    const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(host.stageUrl, { waitUntil: 'load', timeout: 15000 });
    const initialized = await bounded(page.evaluate((input) => window.__CV_STAGE__.init(input), { project: safe.session, frames: safe.frames, baseUrl: host.baseUrl, width, height }), 15000, 'Stage initialization');
    return {
      page, browser, context, host, project, projectDir: original.projectDir, width, height, durationMs: initialized.durationMs, blockedRequests, errors,
      async seek(timeMs, frameIndex = Math.round(timeMs * project.canvas.fps / 1000), audioEnergy = 0) {
        if (options.signal?.aborted) throw new Error('Render cancelled.');
        await bounded(page.evaluate((t) => window.__CV_STAGE__.prepare(t), timeMs), 12000, 'Scene initialization');
        const result = await bounded(page.evaluate(({ timeMs, frameIndex, audioEnergy }) => window.__CV_STAGE__.seek(timeMs, frameIndex, audioEnergy), { timeMs, frameIndex, audioEnergy }), options.frameTimeoutMs || 2000, 'Stage frame');
        if (errors.length) throw new Error(`Scene script failed: ${errors[0]}`); return result;
      },
      async screenshot() { return bounded(page.screenshot({ type: 'png', animations: 'allow' }), 3000, 'Frame capture'); },
      async close() { try { await bounded(browser.close(), 4000, 'Browser shutdown'); } finally { await host.close(); } },
    };
  } catch (error) { if (browser) await browser.close(); await host.close(); throw error; }
}

export async function renderSceneKeyframes(projectPath, { sceneId, progress = [.15, .5, .85], outputDir, ...options } = {}) {
  const stage = await openStage(projectPath, options), timeline = buildTimeline(stage.project), scene = sceneId && timeline.scenes.find((item) => item.id === sceneId);
  if (sceneId && !scene) { await stage.close(); throw new Error('Scene not found.'); }
  try {
    const images = [];
    for (const value of progress) {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('Keyframe progress must be between 0 and 1.');
      const sourceTime = (scene?.startMs || 0) + value * (scene ? scene.durationMs + scene.holdMs : stage.durationMs);
      const timeMs = scene ? outputTimeForSource(sourceTime, timeline.cuts) : sourceTime;
      await stage.seek(Math.min(stage.durationMs - .001, timeMs)); const bytes = await stage.screenshot();
      const file = join(outputDir || resolveProjectAsset(stage.projectDir, 'exports'), `keyframe_${sceneId || 'project'}_${Math.round(value * 100)}_${randomUUID().slice(0, 8)}.png`);
      atomicWrite(file, bytes); images.push({ progress: value, timeMs, path: file, mimeType: 'image/png', bytes });
    }
    return { images, blockedRequests: stage.blockedRequests, durationMs: stage.durationMs };
  } finally { await stage.close(); }
}
function encoderProcess(output, audio, { fps, encoder = 'libx264', ffmpeg = 'ffmpeg', signal }) {
  if (!['libx264', 'h264_nvenc', 'h264_qsv', 'h264_videotoolbox'].includes(encoder)) throw new Error('Unsupported video encoder.');
  const args = ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', 'pipe:0', ...(audio ? ['-i', audio] : []),
    '-c:v', encoder, ...(encoder === 'libx264' ? ['-preset', 'veryfast', '-crf', '18'] : ['-b:v', '12M']), '-pix_fmt', 'yuv420p',
    ...(audio ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-an']), '-movflags', '+faststart', output];
  const child = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }); let stderr = '', failure;
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-6000); }); child.stdin.on('error', (error) => { failure = error; });
  const completed = new Promise((resolve) => { child.on('error', (error) => { failure = error; resolve(-1); }); child.on('close', resolve); });
  const abort = () => child.kill(); signal?.addEventListener('abort', abort, { once: true });
  return {
    async write(bytes) { if (failure || child.exitCode !== null) throw new Error(`Video encoder stopped: ${stderr || failure?.message}`); if (!child.stdin.write(bytes)) await Promise.race([once(child.stdin, 'drain'), completed.then(() => { throw new Error(`Video encoder failed: ${stderr}`); })]); },
    async finish() { child.stdin.end(); const code = await bounded(completed, 60000, 'Video encoding'); signal?.removeEventListener('abort', abort); if (code !== 0 || failure) throw new Error(`FFmpeg encoding failed (${code}): ${stderr || failure?.message}`); },
    kill() { child.kill(); signal?.removeEventListener('abort', abort); },
  };
}
function energyEnvelope(samples, channels = 2) {
  const stride = 960 * channels, energy = [];
  for (let start = 0; start < samples.length; start += stride) { let power = 0, count = 0; for (let i = start; i < Math.min(samples.length, start + stride); i += channels) { power += samples[i] ** 2; count++; } energy.push(Math.min(1, Math.sqrt(power / Math.max(1, count)) * 4)); }
  return energy;
}
export async function renderVideo(projectPath, options = {}) {
  const start = Date.now(), stage = await openStage(projectPath, options);
  const fps = options.fps || stage.project.canvas.fps || 60, frameCount = Math.ceil(stage.durationMs / 1000 * fps), durationMs = frameCount / fps * 1000;
  if (![24, 25, 30, 50, 60].includes(fps) || !frameCount || durationMs > 30 * 60 * 1000 || stage.width % 2 || stage.height % 2) { await stage.close(); throw new Error('Render requires an even frame size, supported fps, and a duration under 30 minutes.'); }
  const outputPath = resolve(options.outputPath || resolveProjectAsset(stage.projectDir, `exports/video_${randomUUID().slice(0, 8)}.mp4`)); mkdirSync(dirname(outputPath), { recursive: true });
  const temporary = join(dirname(outputPath), `.render_${randomUUID()}.mp4`); let encoder;
  try {
    const mix = options.audio === false ? null : await mixProjectAudio({ project: stage.project, projectDir: stage.projectDir }, { ...options, durationMs, outputPath: undefined, includeSamples: true });
    const energy = mix ? energyEnvelope(mix.samples) : [];
    encoder = encoderProcess(temporary, mix?.outputPath, { ...options, fps });
    for (let frame = 0; frame < frameCount; frame++) {
      if (options.signal?.aborted) throw new Error('Render cancelled.');
      const timeMs = frame / fps * 1000;
      await stage.seek(timeMs, frame, energy[Math.floor(timeMs / 20)] || 0); await encoder.write(await stage.screenshot());
      if (frame % 15 === 0 || frame === frameCount - 1) options.onProgress?.({ frame: frame + 1, frameCount, progress: (frame + 1) / frameCount });
    }
    await encoder.finish();
    const measured = await probeMedia(temporary, options), video = measured.streams.find((stream) => stream.codec_type === 'video');
    if (Number(video?.nb_frames) !== frameCount || (mix && !measured.streams.some((stream) => stream.codec_type === 'audio'))) throw new Error('Encoded video failed frame/track verification.');
    renameSync(temporary, outputPath);
    return { outputPath, durationMs: measured.durationMs, fps, frameCount, width: stage.width, height: stage.height, elapsedMs: Date.now() - start,
      hasAudio: Boolean(mix), audio: mix ? { normalizedVoices: mix.normalizedVoices, sfxEvents: mix.sfxEvents, limiterGain: mix.limiterGain } : null, blockedRequests: stage.blockedRequests };
  } finally { encoder?.kill(); await stage.close(); if (existsSync(temporary)) unlinkSync(temporary); }
}
