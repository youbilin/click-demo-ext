/**
 * Browser-only image pipeline used by the service worker and the Studio.
 *
 * Capture flow: `captureVisibleTab` JPEG data URL -> ImageBitmap -> optional
 * destructive redaction -> WebP encode (quality 0.82, see ROADMAP §4.3) -> the
 * bytes are what gets persisted in IndexedDB and later inlined into the export.
 *
 * Every heavy step runs on `OffscreenCanvas` when available so the service
 * worker, the popup and the Studio all share one implementation.
 */

import { applyRedactions, mergeRegions, redactionCoverage } from './pii-redactor.js';
import { reconcileRegionsToFrame } from './model.js';

export const DEFAULT_WEBP_QUALITY = 0.82;
export const MAX_FRAME_WIDTH = 1920;

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('No canvas implementation available in this environment.');
}

/** Converts a data URL to a Blob without fetch (works in service workers). */
export function dataUrlToBlob(dataUrl) {
  const [meta, payload] = String(dataUrl).split(',');
  const mime = /data:([^;]+)/.exec(meta)?.[1] || 'application/octet-stream';
  const isBase64 = /;base64/i.test(meta);
  const binary = isBase64 ? atob(payload) : decodeURIComponent(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export async function blobToDataUrl(blob) {
  if (typeof FileReader === 'function') {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  const buffer = new Uint8Array(await blob.arrayBuffer());
  const { bytesToBase64 } = await import('./storage.js');
  return `data:${blob.type};base64,${bytesToBase64(buffer)}`;
}

export async function decodeDataUrl(dataUrl) {
  if (typeof createImageBitmap !== 'function') throw new Error('createImageBitmap unavailable');
  const blob = dataUrlToBlob(dataUrl);
  return createImageBitmap(blob);
}

export async function decodeBytes(bytes, mime = 'image/webp') {
  if (typeof createImageBitmap !== 'function') throw new Error('createImageBitmap unavailable');
  return createImageBitmap(new Blob([bytes], { type: mime }));
}

/** Draws a bitmap into a canvas, optionally scaled to `maxWidth`. */
export function bitmapToCanvas(bitmap, maxWidth = MAX_FRAME_WIDTH) {
  const ratio = Math.min(1, maxWidth / (bitmap.width || maxWidth));
  const width = Math.max(1, Math.round((bitmap.width || 1) * ratio));
  const height = Math.max(1, Math.round((bitmap.height || 1) * ratio));
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

/**
 * Destructively redacts the given normalized regions on a canvas and returns the
 * canvas plus a coverage report proving the pixels actually changed.
 */
export function applyRedactionsToCanvas(canvas, regions, options = {}) {
  if (!regions?.length) return { canvas, report: { total: 0, changed: 0, ratio: 0 } };
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const { width, height } = canvas;
  const before = ctx.getImageData(0, 0, width, height);
  const working = { data: new Uint8ClampedArray(before.data), width, height };
  applyRedactions(working, regions, options);
  const after = new ImageData(working.data, width, height);
  ctx.putImageData(after, 0, 0);
  const report = redactionCoverage(before, after, regions);
  return { canvas, report };
}

export async function canvasToBlob(canvas, type = 'image/webp', quality = DEFAULT_WEBP_QUALITY) {
  if (typeof canvas.convertToBlob === 'function') return canvas.convertToBlob({ type, quality });
  return await new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))), type, quality);
  });
}

export async function canvasToDataUrl(canvas, type = 'image/webp', quality = DEFAULT_WEBP_QUALITY) {
  if (typeof canvas.convertToBlob === 'function') {
    const blob = await canvas.convertToBlob({ type, quality });
    return blobToDataUrl(blob);
  }
  return canvas.toDataURL(type, quality);
}

/**
 * Full capture pipeline: raw `captureVisibleTab` data URL -> redacted WebP.
 * Reconciles regions against the actual captured bitmap size before redacting
 * so vertical viewport/chrome mismatches never shift capture-time redactions.
 * Returns the data URL plus the stored dimensions (physical pixels) and the
 * reconciled regions that were destructively baked.
 */
export async function processCapturedFrame(dataUrl, regions = [], options = {}) {
  const bitmap = await decodeDataUrl(dataUrl);
  const rawWidth = bitmap.width || 0;
  const rawHeight = bitmap.height || 0;
  const canvas = bitmapToCanvas(bitmap, options.maxWidth ?? MAX_FRAME_WIDTH);
  const width = canvas.width;
  const height = canvas.height;
  if (typeof bitmap.close === 'function') bitmap.close();
  options.prepareCanvas?.(canvas);

  const reconciled = options.reconcileViewport && rawWidth && rawHeight
    ? reconcileRegionsToFrame(regions, options.reconcileViewport, { width: rawWidth, height: rawHeight })
    : (regions || []);
  const merged = reconciled.length
    ? mergeRegions(reconciled, options.regionPadding ?? 0.003).map((r) => ({ ...r, baked: true }))
    : [];

  const { report } = applyRedactionsToCanvas(canvas, merged, options.redaction || {});
  const outDataUrl = await canvasToDataUrl(canvas, options.type || 'image/webp', options.quality ?? DEFAULT_WEBP_QUALITY);

  return { dataUrl: outDataUrl, width, height, rawWidth, rawHeight, report, regions: merged };
}

/** Downscales a stored WebP frame for the GIF export (keeps aspect ratio). */
export async function resizeFrame(dataUrl, targetWidth) {
  const bitmap = await decodeDataUrl(dataUrl);
  const canvas = bitmapToCanvas(bitmap, targetWidth);
  if (typeof bitmap.close === 'function') bitmap.close();
  return canvas;
}
