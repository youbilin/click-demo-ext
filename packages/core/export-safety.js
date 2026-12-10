import { createSession, isFrameAwaitingReview } from './model.js';
import { redactMetadata } from './privacy-metadata.js';
import { stepFrameAssets } from './frame-assets.js';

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
  const safeSession = redactMetadata(createSession(session));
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
    let report = { total: 0, changed: 0, ratio: 0 };
    for (const asset of stepFrameAssets(step)) {
      const read = (key) => source instanceof Map ? source.get(key) : source?.[key];
      const entry = asset.role === 'before' ? url : read(asset.key) || read(asset.frameId) || (asset.role === 'after' && read(`${step.id}_after`)) || asset.src;
      let dataUrl = typeof entry === 'string' ? entry : entry?.dataUrl;
      if (!dataUrl) {
        if (asset.frameId) throw new Error(`Screenshot missing for step ${index + 1} (${asset.role}).`);
        continue;
      }
      if (regions.length || options.transformAll) {
        if (!options.renderFrame) throw new Error('Pixel redaction requires a local image renderer.');
        const result = await options.renderFrame(dataUrl, regions, { step, index, role: asset.role });
        dataUrl = result?.dataUrl;
        report = result?.report || report;
        if (!/^data:image\/(png|jpeg|webp);base64,/i.test(dataUrl || '')) {
          throw new Error(`Could not produce a safe image for step ${index + 1}.`);
        }
      }
      frames[asset.key] = dataUrl;
      if (asset.role === 'micro') step.input.microFrames[asset.index].src = null;
    }
    if (regions.length || options.transformAll) step.regions = (step.regions || []).map((region) => ({ ...region, baked: true }));
    // Embedded sources must never retain the original unredacted pixels.
    step.frame = { before: null, after: null };
    stats.push({ step: index + 1, regions: step.regions?.length || 0, report });
    await options.onFrame?.(index + 1, safeSession.steps.length);
  }
  options.checkCancelled?.();
  return { session: createSession(safeSession), frames, stats };
}
