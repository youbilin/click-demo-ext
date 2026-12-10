import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareExportFrames } from '../../core/export-safety.js';
import { buildTimeline } from '../../core/motion-engine.js';
import { redactMetadata } from '../../core/privacy-metadata.js';
import { readProject, readProjectFrames, resolveProjectAsset, writeAsset, writeProject } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { attachCoverAsset } from '../ai-router/image.mjs';
import { mattePortrait } from './matting.mjs';
import { runMediaCommand } from '../render/media.mjs';

export const COVER_SIZES = { '16:9': [1920, 1080], '3:4': [1242, 1656], '9:16': [1080, 1920] };
export const COVER_TEMPLATES = ['tech-creator-split', 'keynote-hero-float', 'github-radar-card', 'editorial-magazine'];
let fontsReady = false;
function loadFonts() {
  if (fontsReady) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '../node_modules/@fontsource');
  for (const family of ['inter', 'noto-sans-sc']) {
    const dir = join(root, family, 'files');
    for (const name of readdirSync(dir).filter((name) => name.endsWith('-700-normal.woff2') && !name.includes('latin-ext'))) {
      GlobalFonts.registerFromPath(join(dir, name), family === 'inter' ? 'CV Inter' : 'CV Chinese');
    }
  }
  fontsReady = true;
}
async function localImage(bytes) {
  if (bytes.length > 32 * 1024 * 1024) throw new Error('Image exceeds the size limit.');
  const image = await loadImage(bytes);
  if (!image.width || image.width * image.height > 24000000) throw new Error('Image exceeds the pixel limit.');
  return image;
}
function coverage(regions) {
  const grid = new Uint8Array(10000);
  for (const region of regions || []) {
    const left = Math.max(0, Math.floor(region.x * 100)), top = Math.max(0, Math.floor(region.y * 100));
    const right = Math.min(100, Math.ceil((region.x + (region.w ?? region.width)) * 100)), bottom = Math.min(100, Math.ceil((region.y + (region.h ?? region.height)) * 100));
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) grid[y * 100 + x] = 1;
  }
  return grid.reduce((sum, x) => sum + x, 0) / grid.length;
}
export async function scoreCoverImage(bytes, { regions = [], kind = 'capture' } = {}) {
  const image = await localImage(bytes), width = 320, height = Math.max(32, Math.round(image.height / image.width * width));
  const canvas = createCanvas(width, Math.min(height, 640)), ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data, grey = new Float32Array(canvas.width * canvas.height);
  let sum = 0, square = 0, ls = 0, lq = 0, count = 0;
  for (let i = 0; i < grey.length; i++) { const value = .2126 * pixels[i * 4] + .7152 * pixels[i * 4 + 1] + .0722 * pixels[i * 4 + 2]; grey[i] = value; sum += value; square += value * value; }
  for (let y = 1; y < canvas.height - 1; y++) for (let x = 1; x < width - 1; x++) { const i = y * width + x, value = grey[i - 1] + grey[i + 1] + grey[i - width] + grey[i + width] - grey[i] * 4; ls += value; lq += value * value; count++; }
  const laplacianVariance = Math.max(0, lq / count - (ls / count) ** 2), contrast = Math.sqrt(Math.max(0, square / grey.length - (sum / grey.length) ** 2));
  const maskRatio = coverage(regions), sharpness = Math.min(1, Math.log1p(laplacianVariance) / Math.log(2501));
  const privacy = Math.max(0, 1 - maskRatio * (maskRatio > .25 ? 2 : 1.3)), information = Math.min(1, contrast / 60);
  const stepWeight = ['result', 'overview'].includes(kind) ? 1 : kind === 'input' ? .5 : .7;
  return { score: Math.round(100 * (.3 * sharpness + .3 * privacy + .2 * information + .2 * stepWeight)),
    laplacianVariance, contrast, maskRatio, width: image.width, height: image.height };
}
async function previewAsset(projectDir, bytes, prefix = 'preview') {
  const image = await localImage(bytes), canvas = createCanvas(200, Math.max(1, Math.round(image.height / image.width * 200)));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const preview = await canvas.encode('png'); return { previewSrc: writeAsset(projectDir, 'covers/previews', preview, 'png', prefix), previewBytes: preview };
}
export async function selectBestCoverFrames(projectPath, options = {}) {
  const info = readProject(projectPath), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
  const candidates = [], portraits = [];
  for (const step of safe.session.steps) {
    const url = safe.frames[`${step.id}:after`] || safe.frames[step.id]; if (!url) continue;
    const image = await localImage(Buffer.from(url.split(',')[1], 'base64')), canvas = createCanvas(image.width, image.height); canvas.getContext('2d').drawImage(image, 0, 0);
    const bytes = await canvas.encode('png'), score = await scoreCoverImage(bytes, { regions: step.regions, kind: step.kind });
    candidates.push({ sceneId: step.id, kind: step.kind, ...score, src: writeAsset(info.projectDir, 'covers/sources', bytes, 'png', 'ui') });
  }
  if (!candidates.length && info.project.tracks.visual.length) {
    const { openStage } = await import('../render/stage-composer.mjs'), stage = await openStage(projectPath, { width: 960, height: 540 });
    try { for (const scene of buildTimeline(stage.project).scenes) { await stage.seek(scene.startMs + scene.durationMs * .5); const bytes = await stage.screenshot(); candidates.push({ sceneId: scene.id, kind: 'scene', ...await scoreCoverImage(bytes), src: writeAsset(info.projectDir, 'covers/sources', bytes, 'png', 'scene') }); } }
    finally { await stage.close(); }
  }
  for (const clip of info.project.tracks.webcam || []) {
    if (!clip.src) continue;
    const path = resolveProjectAsset(info.projectDir, clip.src);
    for (const progress of [.15, .5, .85]) {
      const timeMs = (clip.trimStartMs || 0) + (clip.durationMs || 1000) * progress;
      const bytes = /\.(png|webp|jpe?g)$/i.test(path) ? readFileSync(path) : (await runMediaCommand('ffmpeg', ['-v', 'error', '-ss', String(timeMs / 1000), '-i', path, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', 'pipe:1'], { ...options, maxBytes: 32 * 1024 * 1024 })).stdout;
      portraits.push({ clipId: clip.id, timeMs, analysis: 'image-quality-only', ...await scoreCoverImage(bytes), src: writeAsset(info.projectDir, 'covers/portraits', bytes, 'png', 'candidate') });
    }
  }
  const top = async (items) => Promise.all(items.sort((a, b) => b.score - a.score).slice(0, 3).map(async (item) => ({ ...item, ...await previewAsset(info.projectDir, readFileSync(resolveProjectAsset(info.projectDir, item.src))) })));
  return { products: await top(candidates), portraits: await top(portraits), portraitScoring: 'Sharpness and contrast; facial pose/expression detection is not available.' };
}

function imageFit(ctx, image, x, y, w, h, contain = false) {
  const scale = contain ? Math.min(w / image.width, h / image.height) : Math.max(w / image.width, h / image.height);
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip(); ctx.drawImage(image, x + (w - image.width * scale) / 2, y + (h - image.height * scale) / 2, image.width * scale, image.height * scale); ctx.restore();
}
function wrapped(ctx, text, width) {
  const lines = []; let line = '';
  for (const word of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    if (ctx.measureText(line + word.segment).width > width && line) { lines.push(line.trim()); line = ''; }
    if (ctx.measureText(word.segment).width > width) {
      for (const char of word.segment) { if (ctx.measureText(line + char).width > width && line) { lines.push(line); line = ''; } line += char; }
    } else line += word.segment;
  }
  if (line.trim()) lines.push(line.trim()); return lines;
}
function title(ctx, text, x, y, w, h, maxSize, color) {
  let size = maxSize, lines;
  do { ctx.font = `700 ${size}px "CV Inter", "CV Chinese", sans-serif`; lines = wrapped(ctx, text, w); if (lines.length * size * 1.18 <= h) break; size -= 2; } while (size > 20);
  ctx.fillStyle = color; ctx.textBaseline = 'top'; lines.forEach((line, i) => ctx.fillText(line, x, y + i * size * 1.18));
  return { lines: lines.length, fontSize: size, bounds: { x, y, width: w, height: lines.length * size * 1.18 } };
}
function panel(ctx, image, x, y, w, h, tilted = false) {
  ctx.save(); ctx.translate(x + w / 2, y + h / 2); if (tilted) ctx.rotate(-.055); ctx.translate(-w / 2, -h / 2);
  ctx.shadowColor = '#00000060'; ctx.shadowBlur = 48; ctx.shadowOffsetY = 20; ctx.fillStyle = '#f5f5f7'; ctx.beginPath(); ctx.roundRect(0, 0, w, h, 18); ctx.fill(); ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  ctx.beginPath(); ctx.roundRect(5, 5, w - 10, h - 10, 14); ctx.clip(); imageFit(ctx, image, 5, 5, w - 10, h - 10, true); ctx.restore();
}

export async function composeCover(projectPath, options = {}) {
  loadFonts(); const { project, projectDir } = readProject(projectPath);
  const templates = options.templates || (options.template ? [options.template] : COVER_TEMPLATES), ratios = options.aspectRatios || [options.aspectRatio || '16:9'];
  if (!templates.length || templates.length > 4 || templates.some((id) => !COVER_TEMPLATES.includes(id))) throw new Error('Choose one to four cover templates.');
  if (!ratios.length || ratios.length > 3 || ratios.some((ratio) => !COVER_SIZES[ratio])) throw new Error('Unsupported cover aspect ratio.');
  const headline = redactMetadata(String(options.title || project.title).trim()); if (!headline || headline.length > 160) throw new Error('Cover title must contain 1 to 160 characters.');
  let productSrc = options.productSrc;
  if (!productSrc) productSrc = (await selectBestCoverFrames(projectPath, options)).products[0]?.src;
  if (!productSrc) throw new Error('Add a product capture or code scene before composing a cover.');
  // Capture sources chosen by the scoring pass have already been destructively redacted.
  // Arbitrary capture paths are re-read through that pass to prevent raw pixels escaping.
  const captures = project.tracks.visual.filter((scene) => scene.type === 'capture-step');
  if (captures.some((scene) => [scene.frame?.before, scene.frame?.after].includes(productSrc))) {
    const safe = await prepareExportFrames(project, readProjectFrames({ project, projectDir }), { renderFrame: renderRedactedFrame });
    const scene = captures.find((scene) => [scene.frame?.before, scene.frame?.after].includes(productSrc));
    const url = safe.frames[`${scene.id}:after`] || safe.frames[scene.id]; productSrc = writeAsset(projectDir, 'covers/sources', Buffer.from(url.split(',')[1], 'base64'), 'png', 'ui');
  }
  const product = await localImage(readFileSync(resolveProjectAsset(projectDir, productSrc)));
  let backgroundSrc = options.backgroundSrc, portraitSrc = options.portraitSrc;
  if (options.backgroundImagePath) backgroundSrc = (await attachCoverAsset(projectPath, options.backgroundImagePath)).src;
  if (options.portraitImagePath) portraitSrc = (await attachCoverAsset(projectPath, options.portraitImagePath, { kind: 'portrait' })).src;
  if (portraitSrc && options.mattePortrait !== false) portraitSrc = (await mattePortrait(projectDir, portraitSrc, options)).src;
  const background = backgroundSrc ? await localImage(readFileSync(resolveProjectAsset(projectDir, backgroundSrc))) : null;
  const portrait = portraitSrc ? await localImage(readFileSync(resolveProjectAsset(projectDir, portraitSrc))) : null;
  const results = [];
  for (const ratio of ratios) for (const template of templates) {
    options.signal?.throwIfAborted(); const [w, h] = COVER_SIZES[ratio], vertical = h > w, canvas = createCanvas(w, h), ctx = canvas.getContext('2d'), pad = w * .06;
    const paper = template === 'editorial-magazine', color = paper ? '#111921' : '#f5f8fa', accent = paper ? '#064fea' : '#7ae3ed';
    ctx.fillStyle = paper ? '#f1ecdf' : '#101922'; ctx.fillRect(0, 0, w, h); if (background && !paper) { imageFit(ctx, background, 0, 0, w, h); ctx.fillStyle = '#06101b75'; ctx.fillRect(0, 0, w, h); }
    const badge = String(options.badge || (template === 'github-radar-card' ? 'OPEN SOURCE' : 'ClickVideo')).slice(0, 40);
    ctx.font = `700 ${w * .023}px "CV Inter", "CV Chinese", sans-serif`; ctx.textBaseline = 'top'; ctx.fillStyle = accent; ctx.fillText(badge, pad, h * .05);
    let typography;
    if (template === 'tech-creator-split' && !vertical) {
      typography = title(ctx, headline, pad, h * .2, w * .46, h * .58, w * .065, color);
      panel(ctx, product, w * .54, h * .25, w * .39, h * .5, true);
      if (portrait) imageFit(ctx, portrait, w * .73, h * .25, w * .25, h * .75, true);
    } else if (template === 'tech-creator-split') {
      typography = title(ctx, headline, pad, h * .13, w - pad * 2, h * .29, w * .093, color);
      ctx.fillStyle = accent; ctx.fillRect(pad, h * .425, w * .14, 6);
      panel(ctx, product, pad * 1.25, h * .5, w - pad * 2.5, h * .34, true);
      if (portrait) imageFit(ctx, portrait, w * .64, h * .52, w * .32, h * .34, true);
    } else if (template === 'github-radar-card') {
      typography = title(ctx, headline, pad, h * .13, w - pad * 2, h * .28, w * .075, color);
      ctx.strokeStyle = '#7ae3ed22'; for (let x = 0; x < w; x += 64) { ctx.beginPath(); ctx.moveTo(x, h * .42); ctx.lineTo(x, h); ctx.stroke(); }
      panel(ctx, product, pad * 1.4, h * .47, w - pad * 2.8, h * .39, true);
      ctx.fillStyle = accent; ctx.font = `700 ${w * .028}px "CV Inter", "CV Chinese", sans-serif`; ctx.fillText(String(options.metric || '').slice(0, 60), pad, h * .92);
    } else {
      typography = title(ctx, headline, pad, h * .13, w - pad * 2, h * .29, w * (vertical ? .094 : .067), color);
      panel(ctx, product, pad, h * .46, w - pad * 2, h * .38, false);
      if (portrait && template !== 'keynote-hero-float') imageFit(ctx, portrait, w * .68, h * .5, w * .28, h * .38, true);
    }
    ctx.fillStyle = paper ? '#526071' : '#aebdc9'; ctx.font = `700 ${w * .022}px "CV Inter", "CV Chinese", sans-serif`;
    ctx.fillText(String(options.subtitle || '').slice(0, 100), pad, h * .91, w - pad * 2);
    const bytes = await canvas.encode('png'), src = writeAsset(projectDir, 'covers/renders', bytes, 'png', 'cover'), preview = await previewAsset(projectDir, bytes, 'feed');
    results.push({ template, aspectRatio: ratio, width: w, height: h, src, ...preview, typography });
  }
  const data = redactMetadata({ version: 1, title: headline, productSrc, portraitSrc, backgroundSrc, candidates: results.map(({ previewBytes, ...row }) => row) });
  const coverRef = writeAsset(projectDir, 'covers', Buffer.from(JSON.stringify(data, null, 2)), 'json', 'cover');
  const latest = readProject(projectPath).project;
  if (latest.revision !== project.revision) throw new Error('The project changed while composing covers. Reload before saving.');
  latest.coverRef = coverRef; const saved = writeProject(projectDir, latest, { updatedBy: 'cover-engine' });
  return { revision: saved.revision, coverRef, candidates: results };
}
