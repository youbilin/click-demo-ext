import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { listenLoopback } from '../packages/engine/net.mjs';
import { createProject } from '../packages/core/model.js';
import { writeProject, readProject, writeAsset, resolveProjectAsset } from '../packages/engine/workspace.mjs';
import { DEFAULT_CONFIG } from '../packages/engine/config/index.mjs';
import { planCoverAssets } from '../packages/engine/ai-router/image.mjs';
import { composeCover, selectBestCoverFrames, scoreCoverImage, COVER_SIZES } from '../packages/engine/cover-engine/index.mjs';
import { mattePortrait } from '../packages/engine/cover-engine/matting.mjs';
const { createCanvas, loadImage } = createRequire(new URL('../packages/engine/package.json', import.meta.url))('@napi-rs/canvas');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'clickvideo-cover-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const canvas = createCanvas(800, 500), ctx = canvas.getContext('2d'); ctx.fillStyle = '#f4f6fa'; ctx.fillRect(0, 0, 800, 500);
  ctx.fillStyle = '#102841'; ctx.fillRect(0, 0, 180, 500); ctx.fillRect(240, 50, 450, 40); ctx.fillStyle = '#056ef0'; ctx.fillRect(240, 130, 350, 200);
  const src = writeAsset(root, 'frames', canvas.toBuffer('image/png'), 'png', 'capture');
  writeProject(root, createProject({ projectId: 'cover', title: '从录制到发布，一个工作台', tracks: { visual: [{ id: 'ui', type: 'capture-step', kind: 'result', frame: { before: src, viewport: { width: 800, height: 500 } }, regions: [{ x: .3, y: .26, w: .438, h: .4, mode: 'solid', baked: false }] }] } }));
  return { root, src };
}
test('cover ranking uses destructively redacted images, mask area, sharpness and result preference', async (t) => {
  const { root, src } = fixture(t), result = await selectBestCoverFrames(root);
  assert.equal(result.products.length, 1); assert.ok(result.products[0].maskRatio > .15); assert.ok(result.products[0].score >= 0 && result.products[0].score <= 100);
  const image = await loadImage(readFileSync(resolveProjectAsset(root, result.products[0].src))), canvas = createCanvas(800, 500), ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
  const pixel = [...ctx.getImageData(300, 200, 1, 1).data]; assert.deepEqual(pixel.slice(0, 3), [17, 24, 39]);
  const raw = readFileSync(resolveProjectAsset(root, src)), resultScore = await scoreCoverImage(raw, { kind: 'result' }), inputScore = await scoreCoverImage(raw, { kind: 'input' }); assert.ok(resultScore.score > inputScore.score);
  assert.equal((await loadImage(result.products[0].previewBytes)).width, 200);
});
test('all four cover templates render Chinese text in all three aspect ratios with 200px previews and persistent coverRef', async (t) => {
  const { root } = fixture(t), result = await composeCover(root, { aspectRatios: Object.keys(COVER_SIZES), subtitle: '真实产品画面 · 多轨配音', badge: '产品演示' });
  assert.equal(result.candidates.length, 12); assert.equal(readProject(root).project.coverRef, result.coverRef);
  for (const candidate of result.candidates) {
    const image = await loadImage(readFileSync(resolveProjectAsset(root, candidate.src))); assert.deepEqual([image.width, image.height], COVER_SIZES[candidate.aspectRatio]);
    assert.equal((await loadImage(candidate.previewBytes)).width, 200); assert.ok(candidate.typography.bounds.y + candidate.typography.bounds.height <= image.height * (candidate.template === 'tech-creator-split' && image.width > image.height ? .8 : .44));
    assert.ok(readFileSync(resolveProjectAsset(root, candidate.src)).length > 10000);
  }
  await assert.rejects(composeCover(root, { productSrc: '../outside.png' }), /relative|workspace|Asset/);
});
test('image routing delegates to the agent, generates a local fallback, and accepts real compatible API images', async (t) => {
  const { root } = fixture(t), delegated = await planCoverAssets(root); assert.equal(delegated.status, 'delegated'); assert.equal(delegated.nextStep.tool, 'compose_cover');
  assert.ok(delegated.prompt.includes('No text')); assert.ok(!JSON.stringify(delegated).includes('secretRef'));
  const local = await planCoverAssets(root, { agentCall: false }); assert.equal(local.status, 'ready'); assert.ok(existsSync(resolveProjectAsset(root, local.src)));
  const png = createCanvas(64, 64).toBuffer('image/png'); let received;
  const server = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; received = { url: req.url, body: JSON.parse(body), authorization: req.headers.authorization }; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })); }); const apiPort = await listenLoopback(server, 0); t.after(() => server.close());
  const config = structuredClone(DEFAULT_CONFIG); config.providers.imageGen.activeProvider = 'openai-compatible'; config.providers.imageGen.openaiCompatible.baseUrl = `http://127.0.0.1:${apiPort}/v1`; config.providers.imageGen.openaiCompatible.secretRef = 'clickvideo:img:test';
  const cloud = await planCoverAssets(root, { agentCall: false, config, secretStore: { get: async () => 'fixture-only' } }); assert.equal(cloud.status, 'ready'); assert.equal(received.url, '/v1/images/generations'); assert.equal(received.authorization, 'Bearer fixture-only'); assert.ok(!JSON.stringify(cloud).includes('fixture-only'));
});
test('pinned MODNet runs on CPU and returns cached transparent PNG without a second inference', { skip: process.env.CLICKVIDEO_TEST_MODELS !== '1' }, async (t) => {
  const { root } = fixture(t), canvas = createCanvas(400, 500), ctx = canvas.getContext('2d'); ctx.fillStyle = '#adbace'; ctx.fillRect(0, 0, 400, 500);
  ctx.fillStyle = '#203d66'; ctx.beginPath(); ctx.ellipse(200, 450, 120, 190, 0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#dfad87'; ctx.beginPath(); ctx.ellipse(200, 180, 65, 90, 0, 0, Math.PI * 2); ctx.fill();
  const src = writeAsset(root, 'covers/portraits', canvas.toBuffer('image/png'), 'png', 'source'), first = await mattePortrait(root, src), cached = await mattePortrait(root, src, { autoDownload: false });
  assert.equal(first.cacheHit, false); assert.equal(cached.cacheHit, true); assert.equal(first.src, cached.src);
  const image = await loadImage(readFileSync(resolveProjectAsset(root, first.src))); ctx.clearRect(0, 0, 400, 500); ctx.drawImage(image, 0, 0); const pixels = ctx.getImageData(0, 0, 400, 500).data;
  assert.ok(Array.from({ length: pixels.length / 4 }, (_, i) => pixels[i * 4 + 3]).some((alpha) => alpha < 240));
});
