import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createProject } from '../../core/model.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { prepareExportFrames } from '../../core/export-safety.js';
import { atomicWrite, readProject, readProjectFrames, resolveProjectAsset } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { isGpuRenderEnabled, launchBrowser } from '../browser.mjs';
import { createAssetHost } from './asset-host.mjs';
import { mixProjectAudio } from './audio-mixer.mjs';
import { defaultFfmpegBinary, probeMedia, runMediaCommand } from './media.mjs';
import { outputTimeForSource } from '../../core/time-edits.js';
import { renderProjectWithCards } from '../../core/render-project.js';
import { EncoderRuntimeError, resolveEncoder, videoCodecArgs } from './hw-encoder.mjs';
import { planRenderSegments, resolveRenderConfig } from './planner.mjs';
import { renderSkiaSegment } from './skia-renderer.mjs';
import { renderDomSegment, runWithConcurrency } from './dom-workers.mjs';
import { resolveProjectStyle } from '../style-resolver.mjs';
import { checkRender, recordRender } from '../production.mjs';
import { drawReviewMark } from './review-mark.mjs';
import { auditBriefJargon } from '../story-brief.mjs';

const requireEngine = createRequire(new URL('../package.json', import.meta.url));
const { createCanvas, loadImage: loadSkiaImage } = requireEngine('@napi-rs/canvas');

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
  const host = await createAssetHost({ ...original, project, configDir: options.configDir }, safe.frames);
  const resolvedStyle = resolveProjectStyle(project, { configDir: options.configDir });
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
      page.evaluate((input) => window.__CV_STAGE__.init(input), {
        project: safe.session,
        frames: safe.frames,
        baseUrl: host.baseUrl,
        width,
        height,
        runtimeMeta: {
          style: resolvedStyle,
          renderTier: options.renderTier || 'preview',
          gpuAccelerated: isGpuRenderEnabled(options),
        },
      }),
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
      async telemetry(sceneId, opts = {}) {
        return bounded(
          page.evaluate(({ sid, o }) => window.__CV_STAGE__.collectTelemetry(sid, o), { sid: sceneId, o: opts }),
          3000,
          'Scene telemetry',
        );
      },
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
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const production = checkRender(original, 'keyframes', options);
  const stage = await openStage(original, options), timeline = buildTimeline(stage.project), scene = sceneId && timeline.scenes.find((item) => item.id === sceneId);
  if (sceneId && !scene) { await stage.close(); throw new Error('Scene not found.'); }
  try {
    if (production.watermark) await stage.page.evaluate(drawReviewMark, { label: production.watermark, width: stage.width, height: stage.height });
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
    return { images, production, blockedRequests: stage.blockedRequests, durationMs: stage.durationMs };
  } finally {
    await stage.close();
  }
}

function fitAuditViewport(project, options = {}) {
  if (options.width && options.height) return { width: Math.round(options.width), height: Math.round(options.height) };
  const baseW = Math.round(project.canvas.width || 1920);
  const baseH = Math.round(project.canvas.height || 1080);
  const maxEdge = options.maxEdge || 960;
  const scale = Math.min(1, maxEdge / Math.max(baseW, baseH));
  return {
    width: Math.max(2, Math.round((baseW * scale) / 2) * 2),
    height: Math.max(2, Math.round((baseH * scale) / 2) * 2),
  };
}

async function sampleImagePixels(pngBytes, sampleW = 160, sampleH = 90) {
  const img = await loadSkiaImage(pngBytes);
  const canvas = createCanvas(sampleW, sampleH);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, sampleW, sampleH);
  return { img, data: ctx.getImageData(0, 0, sampleW, sampleH).data, width: sampleW, height: sampleH };
}

function nonBackgroundRatio(rgba, w, h) {
  // Sample 4 corners as background reference
  const corners = [0, (w - 1) * 4, ((h - 1) * w) * 4, (w * h - 1) * 4];
  let br = 0, bg = 0, bb = 0;
  for (const idx of corners) { br += rgba[idx]; bg += rgba[idx + 1]; bb += rgba[idx + 2]; }
  br /= 4; bg /= 4; bb /= 4;
  let active = 0;
  const total = w * h;
  for (let i = 0; i < total; i += 1) {
    const o = i * 4;
    const diff = Math.abs(rgba[o] - br) + Math.abs(rgba[o + 1] - bg) + Math.abs(rgba[o + 2] - bb);
    if (diff > 28) active += 1;
  }
  return active / Math.max(1, total);
}

function frameMae(a, b) {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < len; i += 4) {
    sum += (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / (3 * 255);
    count += 1;
  }
  return sum / Math.max(1, count);
}

/**
 * Deterministic 6-9 point visual & motion telemetry audit with Contact Sheet output.
 */
export async function auditSceneMotion(projectPath, { sceneId, outputDir, ...options } = {}) {
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const dims = fitAuditViewport(original.project, options);
  const stage = await openStage(original, { ...options, width: dims.width, height: dims.height });
  try {
    const timeline = buildTimeline(stage.project);
    const scene = sceneId
      ? timeline.scenes.find((item) => item.id === sceneId)
      : timeline.scenes.find((item) => item.type === 'code-scene') || timeline.scenes[0];
    if (!scene) throw new Error('Scene not found.');
    const spanMs = Math.max(1, scene.durationMs + scene.holdMs);

    // Gather resolved cues for this scene so audit explicitly samples cue trigger moments
    const cueEntries = [];
    for (const block of stage.project.script?.blocks || []) {
      if (block.sceneId !== scene.id) continue;
      for (const c of block.resolvedCues || []) {
        if (c?.id && Number.isFinite(Number(c.atMs))) cueEntries.push({ id: c.id, atMs: Number(c.atMs) });
      }
    }

    const baseAnchors = [
      { localMs: 0, label: 't=0ms (first)' },
      { localMs: Math.round(spanMs * 0.14), label: 'enter' },
      ...cueEntries.slice(0, 3).map((c) => ({ localMs: Math.min(spanMs - 20, Math.round(c.atMs + 180)), label: `cue:${c.id}`, cueId: c.id })),
      { localMs: Math.round(spanMs * 0.35), label: '35%' },
      { localMs: Math.round(spanMs * 0.50), label: '50%' },
      { localMs: Math.round(spanMs * 0.68), label: '68%' },
      { localMs: Math.round(spanMs * 0.82), label: '82%' },
      { localMs: Math.round(spanMs * 0.96), label: '96% (tail)' },
    ].sort((a, b) => a.localMs - b.localMs);

    // Deduplicate timestamps closer than 80ms (always keeping t=0 and cue points)
    const points = [];
    for (const pt of baseAnchors) {
      if (!points.length || pt.localMs - points.at(-1).localMs >= 80 || pt.cueId) {
        points.push(pt);
      }
    }
    const selected = points.slice(0, 9);
    const hasCaptions = (stage.project.tracks.captions || []).length > 0;
    const captionPos = timeline.director?.captionStyle?.position || 'bottom-center';
    const safeOpts = {
      captionBottomFraction: hasCaptions && !captionPos.startsWith('top') ? 0.18 : 0,
      captionTopFraction: hasCaptions && captionPos.startsWith('top') ? 0.14 : 0,
    };

    const samples = [];
    let prevPixels = null;
    for (let i = 0; i < selected.length; i += 1) {
      const pt = selected[i];
      const sourceTime = scene.startMs + pt.localMs;
      const outTime = Math.min(stage.durationMs - 0.001, outputTimeForSource(sourceTime, timeline.cuts));
      await stage.seek(outTime);
      const bytes = await stage.screenshot();
      const telemetry = scene.type === 'code-scene' ? await stage.telemetry(scene.id, safeOpts) : null;
      const decoded = await sampleImagePixels(bytes, 160, Math.max(45, Math.round((160 * dims.height) / dims.width)));
      const contentRatio = nonBackgroundRatio(decoded.data, decoded.width, decoded.height);
      const deltaMae = prevPixels ? frameMae(prevPixels, decoded.data) : null;
      prevPixels = decoded.data;
      samples.push({
        index: i,
        localMs: pt.localMs,
        progress: Math.round((pt.localMs / spanMs) * 1000) / 1000,
        label: pt.label,
        cueId: pt.cueId || null,
        timeMs: outTime,
        contentRatio: Math.round(contentRatio * 10000) / 10000,
        deltaMae: deltaMae === null ? null : Math.round(deltaMae * 100000) / 100000,
        telemetry,
        bytes,
        img: decoded.img,
      });
    }

    // Reverse-seek determinism check (pick first settled sample past any entry transition)
    const trEnd = (scene.sceneTransition?.durationMs || 0) + 80;
    const detTarget = samples.find((s) => s.localMs >= trEnd) || samples[1] || samples[0];
    await stage.seek(detTarget.timeMs);
    const repeatBytes = await stage.screenshot();
    let deterministic = repeatBytes.equals(detTarget.bytes);
    if (!deterministic) {
      const repDecoded = await sampleImagePixels(repeatBytes, 160, Math.max(45, Math.round((160 * dims.height) / dims.width)));
      const origDecoded = await sampleImagePixels(detTarget.bytes, 160, Math.max(45, Math.round((160 * dims.height) / dims.width)));
      deterministic = frameMae(origDecoded.data, repDecoded.data) < 0.0002;
    }

    // Evaluate diagnostic rules
    const issues = [];
    const first = samples[0];
    if (first.contentRatio < 0.015 && (!first.telemetry || first.telemetry.visibleElementCount === 0)) {
      issues.push({
        severity: 'error',
        code: 'empty-first-frame',
        message: `First frame (t=0ms) appears blank (active pixel ratio ${(first.contentRatio * 100).toFixed(2)}%). Render background & opening state immediately at t=0.`,
        sampleIndex: 0,
      });
    }

    const overflowCount = samples.reduce((sum, s) => sum + (s.telemetry?.overflows?.length || 0), 0);
    if (overflowCount > 0) {
      const sample = samples.find((s) => s.telemetry?.overflows?.length);
      issues.push({
        severity: 'error',
        code: 'overflow-clipping',
        message: `Detected ${overflowCount} viewport/overflow clipping occurrence(s), e.g. "${sample.telemetry.overflows[0].text}" at ${sample.label}.`,
        sampleIndex: sample.index,
        details: sample.telemetry.overflows.slice(0, 5),
      });
    }

    const captionCollisionCount = samples.reduce((sum, s) => sum + (s.telemetry?.captionCollisions?.length || 0), 0);
    if (captionCollisionCount > 0) {
      const sample = samples.find((s) => s.telemetry?.captionCollisions?.length);
      issues.push({
        severity: 'warn',
        code: 'caption-safe-zone-collision',
        message: `Content overlaps caption safe-zone (${captionCollisionCount} hit(s)), e.g. "${sample.telemetry.captionCollisions[0].text}" at ${sample.label}.`,
        sampleIndex: sample.index,
        details: sample.telemetry.captionCollisions.slice(0, 5),
      });
    }

    const smallTextSample = samples.find((s) => s.telemetry?.smallText?.length);
    if (smallTextSample) {
      issues.push({
        severity: 'warn',
        code: 'small-text',
        message: `Small text below mobile legibility threshold (${smallTextSample.telemetry.smallText[0].normalized1080Px}px @1080p): "${smallTextSample.telemetry.smallText[0].text}".`,
        sampleIndex: smallTextSample.index,
      });
    }

    const lowContrastSample = samples.find((s) => s.telemetry?.lowContrast?.length);
    if (lowContrastSample) {
      issues.push({
        severity: 'warn',
        code: 'low-contrast',
        message: `Low text contrast ratio (${lowContrastSample.telemetry.lowContrast[0].ratio}:1): "${lowContrastSample.telemetry.lowContrast[0].text}".`,
        sampleIndex: lowContrastSample.index,
      });
    }

    // Mid-section static deadness check (30%..85% span)
    const midSamples = samples.filter((s) => s.progress >= 0.30 && s.progress <= 0.88 && s.deltaMae !== null);
    const staticMidPairs = midSamples.filter((s) => s.deltaMae < 0.0015).length;
    const midStaticFraction = midSamples.length ? staticMidPairs / midSamples.length : 0;
    if (midSamples.length >= 2 && midStaticFraction > 0.35) {
      issues.push({
        severity: 'warn',
        code: 'static-mid-section',
        message: `Mid-section appears static across ${Math.round(midStaticFraction * 100)}% of sampled intervals (MAE < 0.15%). Add ongoing mechanism, cue progression, or beat motion.`,
      });
    }

    // v5 PPT-Slop & Audience Clarity Diagnostics
    const brief = stage.project.brief || null;
    const maxVisibleChars = Math.max(0, ...samples.map((s) => s.telemetry?.totalVisibleChars || 0));
    const maxParagraphChars = Math.max(0, ...samples.map((s) => s.telemetry?.longestParagraphChars || 0));
    const hasSlideHeader = samples.some((s) => s.telemetry?.hasSlideHeaderStructure);
    const audience = brief?.audience || 'tech-curious';
    const charLimit = brief?.maxOnScreenChars ?? (audience === 'general-public' ? 28 : audience === 'tech-curious' ? 56 : 90);

    if (brief && (maxVisibleChars > Math.max(28, charLimit * 2.2) || (audience === 'general-public' && maxParagraphChars > 22))) {
      issues.push({
        severity: 'warn',
        code: 'ppt-text-wall',
        message: `On-screen text density looks like a PPT slide (${maxVisibleChars} chars visible, longest paragraph ${maxParagraphChars} chars for "${audience}"). Move explanation to narration and keep only brief 1-4 word anchors on screen.`,
      });
    }
    if (hasSlideHeader && spanMs >= 4500) {
      issues.push({
        severity: 'warn',
        code: 'ppt-slide-header',
        message: 'Detected classic PPT slide header + multi-card layout. Prefer a full-bleed animated stage with continuous camera/action transitions.',
      });
    }

    // Action cadence check: flag >= 4.0s continuous span with minimal visual change (MAE < 0.8%)
    let stagnantRunMs = 0;
    let maxStagnantMs = 0;
    for (let i = 1; i < samples.length; i += 1) {
      const dt = Math.max(0, samples[i].localMs - samples[i - 1].localMs);
      if ((samples[i].deltaMae ?? 1) < 0.008) {
        stagnantRunMs += dt;
        maxStagnantMs = Math.max(maxStagnantMs, stagnantRunMs);
      } else {
        stagnantRunMs = 0;
      }
    }
    if (spanMs >= 5000 && maxStagnantMs >= 4000) {
      issues.push({
        severity: 'warn',
        code: 'action-cadence-gap',
        message: `Visual action stalls for ~${(maxStagnantMs / 1000).toFixed(1)}s (>= 4s with MAE < 0.8%). Introduce a visible physical/camera beat every 2-3 seconds.`,
      });
    }

    // Audience jargon overload check (when brief specifies general-public)
    if (brief?.audience === 'general-public') {
      const jAudit = auditBriefJargon(stage.project);
      if (jAudit.jargonWarnings.length > 0) {
        issues.push({
          severity: 'warn',
          code: 'jargon-overload',
          message: `Found ${jAudit.jargonWarnings.length} unexplained technical term(s) for general-public audience: ${[...new Set(jAudit.jargonWarnings.map((w) => w.term))].slice(0, 6).join(', ')}.`,
          details: jAudit.jargonWarnings.slice(0, 6),
        });
      }
    }

    if (!deterministic) {
      issues.push({
        severity: 'error',
        code: 'non-deterministic',
        message: 'Reverse-seek frame did not match byte-for-byte. Derive all rendering purely from timeMs.',
      });
    }

    if (stage.blockedRequests.length > 0) {
      issues.push({
        severity: 'error',
        code: 'external-requests',
        message: `Blocked external network request(s): ${stage.blockedRequests.join(', ')}.`,
      });
    }

    // Compose 3x3 (or 3x2) 1920px-wide Contact Sheet via @napi-rs/canvas
    const cols = 3;
    const rows = Math.ceil(samples.length / cols);
    const sheetW = 1920;
    const pad = 16;
    const headerH = 54;
    const footerH = 44;
    const cellW = Math.floor((sheetW - pad * (cols + 1)) / cols);
    const cellH = Math.round((cellW * dims.height) / dims.width);
    const sheetH = headerH + rows * cellH + (rows + 1) * pad + footerH;

    const canvas = createCanvas(sheetW, sheetH);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b0f18';
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Header
    const errorCount = issues.filter((i) => i.severity === 'error').length;
    const warnCount = issues.filter((i) => i.severity === 'warn').length;
    ctx.fillStyle = '#141b29';
    ctx.fillRect(0, 0, sheetW, headerH);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 20px sans-serif';
    ctx.fillText(`AUDIT CONTACT SHEET · ${scene.id} (${scene.skillId || scene.type}) · ${Math.round(spanMs)}ms`, 20, 34);
    ctx.fillStyle = errorCount ? '#f87171' : warnCount ? '#fbbf24' : '#34d399';
    ctx.font = 'bold 18px sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${errorCount} ERROR · ${warnCount} WARN · ${deterministic ? 'DETERMINISTIC' : 'NON-DET'}`, sheetW - 20, 34);
    ctx.textAlign = 'left';

    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = pad + col * (cellW + pad);
      const y = headerH + pad + row * (cellH + pad);

      ctx.drawImage(s.img, x, y, cellW, cellH);

      // Draw red diagnostic boxes for overflows & caption collisions
      const sx = cellW / dims.width;
      const sy = cellH / dims.height;
      for (const ov of s.telemetry?.overflows || []) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 3;
        ctx.strokeRect(x + ov.rect.x * sx, y + ov.rect.y * sy, Math.max(8, ov.rect.w * sx), Math.max(8, ov.rect.h * sy));
      }
      for (const cc of s.telemetry?.captionCollisions || []) {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(x + cc.rect.x * sx, y + cc.rect.y * sy, Math.max(8, cc.rect.w * sx), Math.max(8, cc.rect.h * sy));
      }

      // Cell border & top label pill
      ctx.strokeStyle = (s.telemetry?.overflows?.length || (i === 0 && first.contentRatio < 0.015)) ? '#ef4444' : '#2a3447';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, cellW, cellH);

      ctx.fillStyle = 'rgba(9, 13, 22, 0.82)';
      ctx.fillRect(x, y, cellW, 28);
      ctx.fillStyle = '#e2e8f0';
      ctx.font = 'bold 14px monospace';
      const maeTxt = s.deltaMae === null ? 'init' : `Δ${(s.deltaMae * 100).toFixed(2)}%`;
      ctx.fillText(`#${i + 1} ${s.localMs}ms (${Math.round(s.progress * 100)}%) ${s.label}`, x + 8, y + 19);
      ctx.textAlign = 'right';
      ctx.fillStyle = s.deltaMae !== null && s.deltaMae < 0.0015 && s.progress >= 0.3 ? '#fbbf24' : '#38bdf8';
      ctx.fillText(maeTxt, x + cellW - 8, y + 19);
      ctx.textAlign = 'left';
    }

    // Footer summary
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, sheetH - footerH, sheetW, footerH);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '15px sans-serif';
    const summaryText = issues.length ? issues.map((it) => `[${it.severity.toUpperCase()}] ${it.code}`).join('  |  ') : 'All automated visual, layout, safe-zone, and motion checks passed.';
    ctx.fillText(summaryText.slice(0, 150), 20, sheetH - 16);

    const contactSheetBytes = canvas.toBuffer('image/png');
    const outDir = outputDir || resolveProjectAsset(stage.projectDir, 'exports');
    mkdirSync(outDir, { recursive: true });
    const contactSheetPath = join(outDir, `audit_contact_${scene.id}_${randomUUID().slice(0, 8)}.png`);
    atomicWrite(contactSheetPath, contactSheetBytes);

    return {
      ok: errorCount === 0,
      sceneId: scene.id,
      durationMs: Math.round(spanMs),
      deterministic,
      blockedRequests: stage.blockedRequests,
      issues,
      metrics: {
        firstFrameContentRatio: first.contentRatio,
        overflowCount,
        captionCollisionCount,
        midStaticFraction: Math.round(midStaticFraction * 1000) / 1000,
        maxVisibleChars,
        maxParagraphChars,
        maxStagnantMs: Math.round(maxStagnantMs),
        sampleCount: samples.length,
      },
      samples: samples.map(({ bytes, img, ...rest }) => rest),
      contactSheetPath,
      contactSheetBytes,
      mimeType: 'image/png',
    };
  } finally {
    await stage.close();
  }
}

/**
 * Renders a 6-frame horizontal transition strip across [startMs - 60ms, startMs + durationMs + 60ms]
 * for inspecting focus zoom-through, iris, wipe, whip-pan, and cut continuity.
 */
export async function renderTransitionStrip(projectPath, { sceneId, frames = 6, outputDir, ...options } = {}) {
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const dims = fitAuditViewport(original.project, { ...options, maxEdge: options.maxEdge || 640 });
  const stage = await openStage(original, { ...options, width: dims.width, height: dims.height });
  try {
    const timeline = buildTimeline(stage.project);
    let scene = sceneId ? timeline.scenes.find((item) => item.id === sceneId) : null;
    if (!scene) {
      scene = timeline.scenes.find((item, idx) => idx > 0 && item.sceneTransition && item.sceneTransition.type !== 'cut')
        || timeline.scenes[1]
        || timeline.scenes[0];
    }
    if (!scene) throw new Error('Scene not found.');

    const tr = scene.sceneTransition || { type: 'cut', durationMs: 0 };
    const trDur = Math.max(0, Number(tr.durationMs) || 0);
    const count = Math.max(4, Math.min(8, Math.round(Number(frames) || 6)));
    const prePad = 60;
    const postPad = trDur > 0 ? 60 : 180;
    const winStart = Math.max(0, scene.startMs - prePad);
    const winEnd = Math.min(stage.durationMs - 1, scene.startMs + trDur + postPad);

    const captured = [];
    for (let i = 0; i < count; i += 1) {
      const ratio = count === 1 ? 0 : i / (count - 1);
      const sourceTime = winStart + (winEnd - winStart) * ratio;
      const outTime = Math.min(stage.durationMs - 0.001, Math.max(0, outputTimeForSource(sourceTime, timeline.cuts)));
      await stage.seek(outTime);
      const bytes = await stage.screenshot();
      const img = await loadSkiaImage(bytes);
      captured.push({
        index: i,
        timeMs: Math.round(outTime),
        relativeMs: Math.round(sourceTime - scene.startMs),
        img,
      });
    }

    const pad = 12;
    const headerH = 44;
    const tileW = 320;
    const tileH = Math.round((tileW * dims.height) / dims.width);
    const stripW = pad + count * (tileW + pad);
    const stripH = headerH + tileH + pad * 2;

    const canvas = createCanvas(stripW, stripH);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b0f18';
    ctx.fillRect(0, 0, stripW, stripH);

    ctx.fillStyle = '#141b29';
    ctx.fillRect(0, 0, stripW, headerH);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 18px sans-serif';
    ctx.fillText(`TRANSITION STRIP · ${scene.id} · ${tr.type} (${trDur}ms)`, 16, 28);

    for (let i = 0; i < captured.length; i += 1) {
      const f = captured[i];
      const x = pad + i * (tileW + pad);
      const y = headerH + pad;
      ctx.drawImage(f.img, x, y, tileW, tileH);
      ctx.strokeStyle = f.relativeMs >= 0 && f.relativeMs <= trDur ? '#38bdf8' : '#334155';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, tileW, tileH);
      ctx.fillStyle = 'rgba(9, 13, 22, 0.82)';
      ctx.fillRect(x, y, tileW, 24);
      ctx.fillStyle = f.relativeMs >= 0 ? '#7dd3fc' : '#94a3b8';
      ctx.font = 'bold 13px monospace';
      const sign = f.relativeMs >= 0 ? '+' : '';
      ctx.fillText(`${sign}${f.relativeMs}ms`, x + 8, y + 16);
    }

    const stripBytes = canvas.toBuffer('image/png');
    const outDir = outputDir || resolveProjectAsset(stage.projectDir, 'exports');
    mkdirSync(outDir, { recursive: true });
    const stripPath = join(outDir, `transition_strip_${scene.id}_${tr.type}_${randomUUID().slice(0, 8)}.png`);
    atomicWrite(stripPath, stripBytes);

    return {
      sceneId: scene.id,
      transitionType: tr.type,
      durationMs: trDur,
      blockedRequests: stage.blockedRequests,
      frames: captured.map(({ img, ...rest }) => rest),
      stripPath,
      stripBytes,
      mimeType: 'image/png',
    };
  } finally {
    await stage.close();
  }
}

/**
 * v5 Cold-Read Audit: runs full motion/PPT-slop audit PLUS renders a native 1080p full-detail
 * hero frame so the Agent/human can perform a stranger's Cold-Read inspection before full MP4 render.
 */
export async function coldReadAudit(projectPath, { sceneId, heroProgress = 0.52, outputDir, ...options } = {}) {
  const audit = await auditSceneMotion(projectPath, { sceneId, outputDir, ...options });
  const kf = await renderSceneKeyframes(projectPath, {
    sceneId: audit.sceneId,
    progress: [Math.max(0.05, Math.min(0.95, Number(heroProgress) || 0.52))],
    width: options.nativeWidth || 1920,
    height: options.nativeHeight || 1080,
    outputDir,
    ...options,
  });
  const hero = kf.images[0];
  return {
    ...audit,
    heroStillPath: hero?.path || null,
    heroStillBytes: hero?.bytes || null,
    images: [
      { label: 'contact-sheet', path: audit.contactSheetPath, bytes: audit.contactSheetBytes, mimeType: 'image/png' },
      ...(hero ? [{ label: 'native-1080p-hero', path: hero.path, bytes: hero.bytes, mimeType: 'image/png' }] : []),
    ],
    coldReadChecklist: [
      '1. Blind 3-second read: Does a stranger immediately recognize the hero subject without reading code? Does anything look like a crude box, plastic pipe, or toy?',
      '2. Anti-PPT check: Is the screen acting out a story rather than showing a top slide title + explanatory paragraph + 2 static boxes?',
      '3. Audience clarity: Can the target audience understand every visible word without looking up technical acronyms?',
      '4. Palette & exposure: Is the palette restrained to 1 signature accent with zero blown-out white screens or bloom blobs?',
      '5. Action cadence: Does a meaningful visual beat occur every 2-3 seconds across the Contact Sheet?',
    ],
  };
}

function energyEnvelope(samples, channels = 2) {
  const stride = 960 * channels, energy = [];
  const attack = 1 - Math.exp(-20 / 90);
  const release = 1 - Math.exp(-20 / 260);
  let smoothed = 0;
  for (let start = 0; start < samples.length; start += stride) {
    let power = 0, count = 0;
    for (let i = start; i < Math.min(samples.length, start + stride); i += channels) { power += samples[i] ** 2; count++; }
    const raw = Math.min(1, Math.sqrt(power / Math.max(1, count)) * 3.5);
    smoothed += (raw - smoothed) * (raw > smoothed ? attack : release);
    energy.push(smoothed);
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
  const original = typeof projectPath === 'string' ? readProject(projectPath) : projectPath;
  const project = options.titleCards === false ? createProject(original.project) : renderProjectWithCards(original.project);
  const config = resolveRenderConfig(project, options);
  const { width, height, fps, preset, pipeline, maxWorkers } = config;

  if (width < 2 || height < 2 || width > 7680 || height > 7680 || width * height > 34000000) {
    throw new Error('Invalid render dimensions.');
  }
  const timeline = buildTimeline(project);
  const production = checkRender(original, 'video', options);
  const ffmpeg = options.ffmpeg || defaultFfmpegBinary();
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
  const resolvedStyle = resolveProjectStyle(safe.session, { configDir: options.configDir });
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
            watermark: production.watermark,
            encoder: encoderName,
            preset,
            ffmpeg,
            segment: false,
            signal: options.signal,
            onFrame: (done) => report(0, done),
          });
        } else {
          if (!host) host = await createAssetHost({ ...original, project: safe.session, configDir: options.configDir }, safe.frames);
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
            watermark: production.watermark,
            encoder: encoderName,
            preset,
            ffmpeg,
            segment: false,
            energy,
            runtimeMeta: { style: resolvedStyle, music: mix?.beatGrid || null, renderTier: preset === 'draft' ? 'draft' : 'master', gpuAccelerated: isGpuRenderEnabled(options) },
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
        host = await createAssetHost({ ...original, project: safe.session, configDir: options.configDir }, safe.frames);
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
              watermark: production.watermark,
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
              watermark: production.watermark,
              encoder: encoderName,
              preset,
              ffmpeg,
              segment: true,
              energy,
              runtimeMeta: { style: resolvedStyle, music: mix?.beatGrid || null, renderTier: preset === 'draft' ? 'draft' : 'master', gpuAccelerated: isGpuRenderEnabled(options) },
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
      outputPath, production,
      durationMs: measured.durationMs,
      fps,
      frameCount,
      width,
      height,
      elapsedMs: Date.now() - start,
    const renderHash = recordRender(original, production, outputPath);
    if (renderHash) production.renderHash = renderHash;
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
