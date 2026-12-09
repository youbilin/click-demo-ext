import { applyRedactions, redactionCoverage } from '../packages/core/pii-redactor.js';
import { dataUrlToBytes } from '../packages/core/storage.js';

let canvasModule;
export async function localCanvas() {
  if (!canvasModule) {
    canvasModule = import('@napi-rs/canvas').catch((error) => {
      canvasModule = null;
      throw new Error('Install the local image renderer with npm ci --prefix mcp before exporting redacted images.', { cause: error });
    });
  }
  return canvasModule;
}

export async function renderRedactedFrame(url, regions) {
  if (!/^data:image\/(png|jpeg|webp);base64,/i.test(url || '')) {
    throw new Error('Only local PNG, JPEG and WebP screenshots can be exported.');
  }
  const bytes = dataUrlToBytes(url);
  if (!bytes.length || bytes.length > 32 * 1024 * 1024) throw new Error('Screenshot exceeds the 32 MB image limit.');
  const { createCanvas, loadImage } = await localCanvas();
  const image = await loadImage(Buffer.from(bytes));
  if (!image.width || !image.height || image.width * image.height > 24_000_000) {
    throw new Error('Screenshot exceeds the 24 megapixel image limit.');
  }
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const before = { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(pixels.data) };
  applyRedactions(pixels, regions);
  context.putImageData(pixels, 0, 0);
  const report = redactionCoverage(before, pixels, regions);
  const encoded = await canvas.encode('png');
  return { dataUrl: `data:image/png;base64,${encoded.toString('base64')}`, report };
}
