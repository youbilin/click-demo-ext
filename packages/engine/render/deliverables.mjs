import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { relative } from 'node:path';
import { prepareExportFrames } from '../../core/export-safety.js';
import { exportInteractiveHtml } from '../../core/html-exporter.js';
import { buildMarkdownBlogPackage, buildRichBlogHtml } from '../../core/blog-exporter.js';
import { zipParts } from '../../core/zip.js';
import { readProject, readProjectFrames, resolveProjectAsset, writeAsset } from '../workspace.mjs';
import { renderRedactedFrame } from '../raster.mjs';
import { composeCover } from '../cover-engine/index.mjs';
import { renderVideo } from './stage-composer.mjs';
import { runMediaCommand } from './media.mjs';

export async function articlePackage(projectPath) {
  const info = readProject(projectPath), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
  for (const step of safe.session.steps) {
    const block = info.project.script.blocks.find((block) => block.sceneId === step.id);
    if (block?.text) step.note = block.text;
  }
  const markdown = buildMarkdownBlogPackage(safe.session, { frames: safe.frames, lang: 'zh' });
  const richHtml = buildRichBlogHtml(safe.session, safe.frames, { lang: 'zh' });
  return { ...markdown, richHtml, frames: safe.frames, project: safe.session };
}
export async function exportHtml(projectPath) {
  const info = readProject(projectPath), safe = await prepareExportFrames(info.project, readProjectFrames(info), { renderFrame: renderRedactedFrame });
  return { src: writeAsset(info.projectDir, 'exports', Buffer.from(exportInteractiveHtml(safe.session, { frames: safe.frames })), 'html', 'interactive') };
}
export async function exportArticle(projectPath) {
  const { projectDir } = readProject(projectPath), article = await articlePackage(projectPath), entries = [{ name: article.filename, data: article.markdown }, { name: 'article.html', data: article.richHtml }];
  for (const asset of article.assets) {
    const url = article.frames[asset.stepId]; if (url) entries.push({ name: `assets/${asset.filename}`, data: Buffer.from(url.split(',')[1], 'base64') });
  }
  return { src: writeAsset(projectDir, 'exports', Buffer.concat(zipParts(entries).map((part) => Buffer.from(part))), 'zip', 'article') };
}
export async function exportGif(projectPath, options = {}) {
  const { projectDir } = readProject(projectPath), video = await renderVideo(projectPath, { ...options, width: options.width || 960, fps: 30, audio: false });
  const src = `exports/demo_${randomUUID().slice(0, 8)}.gif`, outputPath = resolveProjectAsset(projectDir, src);
  await runMediaCommand('ffmpeg', ['-v', 'error', '-y', '-i', video.outputPath, '-filter_complex', 'fps=15,scale=720:-2:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer', '-loop', '0', outputPath], options);
  return { src, outputPath, durationMs: video.durationMs };
}
export async function exportDelivery(projectPath, options = {}) {
  const { projectDir } = readProject(projectPath), video = await renderVideo(projectPath, options), html = await exportHtml(projectPath), article = await exportArticle(projectPath);
  const cover = await composeCover(projectPath, { ...options, aspectRatios: ['16:9', '3:4', '9:16'], templates: [options.template || 'keynote-hero-float'] });
  const entries = [{ name: 'video.mp4', data: readFileSync(video.outputPath) }, { name: 'interactive.html', data: readFileSync(resolveProjectAsset(projectDir, html.src)) }, { name: 'article.zip', data: readFileSync(resolveProjectAsset(projectDir, article.src)) },
    ...cover.candidates.map((candidate) => ({ name: `cover-${candidate.aspectRatio.replace(':', '-')}.png`, data: readFileSync(resolveProjectAsset(projectDir, candidate.src)) }))];
  const src = writeAsset(projectDir, 'exports', Buffer.concat(zipParts(entries).map((part) => Buffer.from(part))), 'zip', 'delivery');
  return { src, assets: [relative(projectDir, video.outputPath).replaceAll('\\', '/'), html.src, article.src, ...cover.candidates.map((item) => item.src)], coverRef: cover.coverRef };
}
