import { createCanvas, loadImage } from '@napi-rs/canvas';
import { applyRedactions, redactionCoverage } from '../core/pii-redactor.js';
import { dataUrlToBytes } from '../core/storage.js';
export async function renderRedactedFrame(url, regions) {
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(url || '')) throw new Error('Only local image frames can be rendered.');
  const bytes = dataUrlToBytes(url); if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('Image exceeds the size limit.');
  const image = await loadImage(Buffer.from(bytes)); if (image.width * image.height > 24000000) throw new Error('Image exceeds the pixel limit.');
  const canvas = createCanvas(image.width, image.height), ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height), before = { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(pixels.data) };
  applyRedactions(pixels, regions); ctx.putImageData(pixels, 0, 0);
  return { dataUrl: `data:image/png;base64,${(await canvas.encode('png')).toString('base64')}`, report: redactionCoverage(before, pixels, regions) };
}
