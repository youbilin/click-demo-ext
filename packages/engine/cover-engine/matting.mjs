import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { ensureModel, MODNET } from '../models.mjs';
import { atomicWrite, resolveProjectAsset } from '../workspace.mjs';

/** MODNet preprocessing follows the pinned model card: RGB, [0,1] -> [-1,1], NCHW. */
export async function mattePortrait(projectDir, source, options = {}) {
  const input = readFileSync(resolveProjectAsset(projectDir, source));
  const key = createHash('sha256').update(input).update(MODNET.sha256).digest('hex');
  const src = `covers/portraits/portrait_${key.slice(0, 24)}.png`, path = resolveProjectAsset(projectDir, src);
  if (existsSync(path)) { await loadImage(readFileSync(path)); return { src, cacheHit: true, modelId: MODNET.id }; }
  const model = await ensureModel(MODNET, options), image = await loadImage(input);
  if (!image.width || image.width * image.height > 24000000) throw new Error('Portrait exceeds the pixel limit.');
  const scale = 512 / Math.min(image.width, image.height);
  const width = Math.max(32, Math.min(1024, Math.round(image.width * scale / 32) * 32));
  const height = Math.max(32, Math.min(1024, Math.round(image.height * scale / 32) * 32));
  const sample = createCanvas(width, height), ctx = sample.getContext('2d'); ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height), size = width * height, data = new Float32Array(size * 3);
  for (let i = 0; i < size; i++) for (let c = 0; c < 3; c++) data[c * size + i] = pixels.data[i * 4 + c] / 127.5 - 1;
  const session = await InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 2 });
  try {
    options.signal?.throwIfAborted();
    const output = await session.run({ [session.inputNames[0]]: new Tensor('float32', data, [1, 3, height, width]) });
    const alpha = output[session.outputNames[0]], ah = alpha.dims.at(-2), aw = alpha.dims.at(-1);
    if (!aw || !ah || alpha.data.length !== aw * ah) throw new Error('Unexpected portrait model output.');
    const mask = createCanvas(aw, ah), mctx = mask.getContext('2d'), mp = mctx.getImageData(0, 0, aw, ah);
    for (let i = 0; i < alpha.data.length; i++) { mp.data[i * 4] = mp.data[i * 4 + 1] = mp.data[i * 4 + 2] = 255; mp.data[i * 4 + 3] = Math.round(Math.max(0, Math.min(1, alpha.data[i])) * 255); }
    mctx.putImageData(mp, 0, 0);
    const canvas = createCanvas(image.width, image.height), final = canvas.getContext('2d'); final.drawImage(image, 0, 0);
    final.globalCompositeOperation = 'destination-in'; final.drawImage(mask, 0, 0, image.width, image.height);
    options.signal?.throwIfAborted(); atomicWrite(path, await canvas.encode('png'));
    return { src, cacheHit: false, modelId: MODNET.id, width: image.width, height: image.height };
  } finally { await session.release(); }
}
