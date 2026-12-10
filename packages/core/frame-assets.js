/** Portable frame keys shared by storage, players and workspace adapters. */
export function stepFrameAssets(step) {
  return [
    { key: step.id, role: 'before', frameId: step.frameId, src: step.frame?.before },
    { key: `${step.id}:after`, role: 'after', frameId: step.afterFrameId, src: step.frame?.after },
    ...(step.input?.microFrames || []).map((frame, index) => ({
      key: `${step.id}:micro:${index}`, role: 'micro', index, frameId: frame.frameId, src: frame.src,
    })),
  ];
}

export function setStepFrameId(step, asset, frameId) {
  if (asset.role === 'before') step.frameId = frameId;
  else if (asset.role === 'after') step.afterFrameId = frameId;
  else step.input.microFrames[asset.index].frameId = frameId;
}

export function referencedFrameIds(session) {
  return (session.steps || []).flatMap((step) => stepFrameAssets(step).map((asset) => asset.frameId).filter(Boolean));
}

/** Preserve lineage IDs while updating every scene association after an import. */
export function remapSceneReferences(value, ids) {
  if (Array.isArray(value)) return value.map((item) => remapSceneReferences(item, ids));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    ['id', 'sceneId', 'stepId'].includes(key) && ids.has(item) ? ids.get(item) : remapSceneReferences(item, ids),
  ]));
}
