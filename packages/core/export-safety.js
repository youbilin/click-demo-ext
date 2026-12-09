import { isFrameAwaitingReview } from './model.js';
import { redactMetadata } from './privacy-metadata.js';

export function exportFrameUrl(step, index, source) {
  const read = (key) => source instanceof Map ? source.get(key) : source?.[key];
  const entry = read(step.id) || read(`f${index}`) || read(String(index)) || read(step.frameId);
  return typeof entry === 'string' ? entry : entry?.dataUrl || null;
}

/** Every public image exit must use this pass, including agent screenshots. */
export async function prepareExportFrames(session, source, options = {}) {
  if (session.steps.some(isFrameAwaitingReview)) {
    throw new Error('Review frames awaiting desktop OCR before exporting.');
  }
  const safeSession = redactMetadata(structuredClone(session));
  const frames = {};
  const stats = [];
  for (const [index, step] of safeSession.steps.entries()) {
    options.checkCancelled?.();
    const url = exportFrameUrl(step, index, source);
    if (!url) {
      if (step.frameId || step.captureStatus === 'missing') throw new Error(`Screenshot missing for step ${index + 1}. Repair this step before exporting.`);
      continue;
    }
    const regions = (step.regions || []).filter((region) => !region.baked);
    let dataUrl = url;
    let report = { total: 0, changed: 0, ratio: 0 };
    if (regions.length || options.transformAll) {
      if (!options.renderFrame) throw new Error('Pixel redaction requires a local image renderer.');
      const result = await options.renderFrame(url, regions, { step, index });
      dataUrl = result?.dataUrl;
      report = result?.report || report;
      if (!/^data:image\/(png|jpeg|webp);base64,/i.test(dataUrl || '')) {
        throw new Error(`Could not produce a safe image for step ${index + 1}.`);
      }
      step.regions = (step.regions || []).map((region) => ({ ...region, baked: true }));
    }
    frames[step.id] = dataUrl;
    stats.push({ step: index + 1, regions: step.regions?.length || 0, report });
    await options.onFrame?.(index + 1, safeSession.steps.length);
  }
  options.checkCancelled?.();
  return { session: safeSession, frames, stats };
}
