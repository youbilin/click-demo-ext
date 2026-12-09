import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createSession } from '../packages/core/model.js';
import { prepareExportFrames } from '../packages/core/export-safety.js';
import { handleToolCall } from '../mcp/server.mjs';
import { localCanvas, renderRedactedFrame } from '../mcp/raster.mjs';

async function fixture() {
  const { createCanvas } = await localCanvas();
  const canvas = createCanvas(32, 16);
  const context = canvas.getContext('2d');
  context.fillStyle = '#e04030';
  context.fillRect(0, 0, 32, 16);
  const url = `data:image/png;base64,${(await canvas.encode('png')).toString('base64')}`;
  const session = createSession({
    id: 'session_safe', viewport: { width: 32, height: 16 },
    steps: [{ id: 'step_safe', frameId: 'frame_safe', viewport: { width: 32, height: 16 }, ocrStatus: 'done' }],
  });
  return { session, frames: { step_safe: url } };
}

async function verifyPixels(url) {
  const { loadImage, createCanvas } = await localCanvas();
  const image = await loadImage(Buffer.from(url.split(',')[1], 'base64'));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const masked = [...context.getImageData(4, 8, 1, 1).data];
  const untouched = [...context.getImageData(24, 8, 1, 1).data];
  assert.deepEqual(masked, [17, 24, 39, 255]);
  assert.deepEqual(untouched, [224, 64, 48, 255]);
}

test('safe export rewrites manual regions, preserves unrelated pixels and keeps the editable source intact', async () => {
  const project = await fixture();
  project.session.steps[0].regions = [{ x: 0, y: 0, w: 0.5, h: 1, mode: 'solid', baked: false }];
  const result = await prepareExportFrames(project.session, project.frames, { renderFrame: renderRedactedFrame });
  await verifyPixels(result.frames.step_safe);
  assert.notEqual(result.frames.step_safe, project.frames.step_safe);
  assert.equal(result.session.steps[0].regions[0].baked, true);
  assert.equal(project.session.steps[0].regions[0].baked, false);
});

test('MCP screenshots, HTML, Remotion assets and CLI exports all apply newly added redactions', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'clickvideo-safe-'));
  assert.ok(resolve(directory).startsWith(resolve(tmpdir())));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const project = await fixture();
  const projectPath = join(directory, 'project.clickdemo.json');
  writeFileSync(projectPath, JSON.stringify({ format: 'clickdemo-bundle', version: 1, ...project }));
  await handleToolCall('add_redaction', { projectPath, stepIndex: 1, x: 0, y: 0, w: 0.5, h: 1, mode: 'solid' });
  const shot = await handleToolCall('get_step_screenshot', { projectPath, stepIndex: 1 });
  const block = shot.content.find((item) => item.type === 'image');
  await verifyPixels(`data:${block.mimeType};base64,${block.data}`);

  const outputPath = join(directory, 'export.html');
  await handleToolCall('export_html', { projectPath, outputPath });
  const html = readFileSync(outputPath, 'utf8');
  assert.ok(!html.includes(project.frames.step_safe));
  await verifyPixels(html.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)[0]);

  const outputDir = join(directory, 'assets');
  await handleToolCall('export_remotion_assets', { projectPath, outputDir });
  await verifyPixels(`data:image/png;base64,${readFileSync(join(outputDir, 'frames/step-01.png')).toString('base64')}`);

  const patchPath = join(directory, 'patch.json');
  const bundlePath = join(directory, 'safe.clickdemo.json');
  const cliHtml = join(directory, 'cli.html');
  writeFileSync(patchPath, JSON.stringify({ director: { motion: { preset: 'tutorial-calm' } } }));
  const cli = spawnSync(process.execPath, ['scripts/director.mjs', 'apply', projectPath, patchPath, '--out', bundlePath, '--html', cliHtml], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  await verifyPixels(bundle.frames.step_safe);
  assert.equal(bundle.session.steps[0].regions[0].baked, true);
  await verifyPixels(readFileSync(cliHtml, 'utf8').match(/data:image\/png;base64,[A-Za-z0-9+/=]+/)[0]);
});

test('safe export rejects unfinished OCR, missing images and missing raster support before returning bytes', async () => {
  const project = await fixture();
  project.session.steps[0].ocrStatus = 'pending';
  await assert.rejects(prepareExportFrames(project.session, project.frames), /OCR/);
  project.session.steps[0].ocrStatus = 'done';
  await assert.rejects(prepareExportFrames(project.session, {}), /missing/);
  project.session.steps[0].regions = [{ x: 0, y: 0, w: 1, h: 1, mode: 'solid' }];
  await assert.rejects(prepareExportFrames(project.session, project.frames), /renderer/);
});
