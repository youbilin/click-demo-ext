import { createStep } from './model.js';

export function frameIssues(session, frames = {}, decodeFailures = new Set()) {
  return (session?.steps || []).flatMap((step, index) => {
    let reason = null;
    if (step.captureStatus === 'missing' || ((step.frameId || step.captureStatus === 'ready') && !frames[step.id])) reason = 'missing';
    else if (decodeFailures.has(step.id)) reason = 'unreadable';
    else if (step.ocrStatus === 'failed') reason = 'review';
    else if (step.ocrStatus === 'pending') reason = 'pending';
    return reason ? [{ stepId: step.id, index, reason }] : [];
  });
}

/** Retakes replace capture data only; the original step keeps its editorial identity. */
export function replaceStepCapture(step, { width, height, sourceStep = null }) {
  if (sourceStep?.ocrStatus === 'pending') throw new Error('Wait for screenshot review to finish.');
  const viewport = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  const capture = sourceStep || step;
  const nx = capture.nx;
  const ny = capture.ny;
  const nRect = capture.nRect;
  const regions = [...step.regions.map((region) => ({ ...region, baked: false })), ...(sourceStep?.regions || [])];
  const unique = [...new Map(regions.map((region) => [JSON.stringify(region), region])).values()];
  return createStep({
    ...step, viewport, nx, ny, x: nx * viewport.width, y: ny * viewport.height,
    nRect, rect: nRect ? { left: nRect.x * viewport.width, top: nRect.y * viewport.height, width: nRect.w * viewport.width, height: nRect.h * viewport.height } : null,
    frameId: null, captureStatus: 'ready', captureError: '',
    ocrStatus: sourceStep?.ocrStatus || 'skipped',
    regions: unique, piiTypes: [...new Set([...step.piiTypes, ...(sourceStep?.piiTypes || [])])],
    ...(sourceStep ? { source: sourceStep.source, desktop: sourceStep.desktop, pageUrl: sourceStep.pageUrl, selector: sourceStep.selector } : {}),
  });
}
