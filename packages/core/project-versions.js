import { createId, createStep, MAX_STEPS, projectKey } from './model.js';
import { redactText } from './pii-redactor.js';
import { remapSceneReferences, setStepFrameId, stepFrameAssets } from './frame-assets.js';

export function advanceProject(session, base = session) {
  return {
    ...session,
    projectId: projectKey(base.projectId) || projectKey(base.id) || createId('project'),
    revisionId: createId('revision'),
    ancestors: [...new Set([...(base.ancestors || []), base.revisionId].filter(Boolean))].slice(-2048),
    historyOf: base.historyOf || null,
  };
}

export function compareProjectVersions(incoming, local) {
  if (!local?.revisionId || !incoming.revisionId || incoming.projectId !== local.projectId) return 'unrelated';
  if (incoming.revisionId === local.revisionId) return 'duplicate';
  if (local.ancestors?.includes(incoming.revisionId)) return 'older';
  if (incoming.ancestors?.includes(local.revisionId)) return 'update';
  return 'conflict';
}

export function newProjectCopy(session) {
  return advanceProject(session, { projectId: createId('project') });
}

/** An update is gated by the last persisted version, including legacy projects. */
export function projectSaveBase(session) {
  return { revisionId: session.revisionId || null, updatedAt: session.updatedAt || 0 };
}

export function matchesProjectBase(session, base) {
  return Boolean(session && base
    && (session.revisionId || null) === (base.revisionId || null)
    && ((base.revisionId && !base.exact) || (session.updatedAt || 0) === base.updatedAt));
}

export function copyProjectFrames(session, sourceFrames, id = createId('session'), { allowMissing = false } = {}) {
  const frames = {};
  const ids = new Map();
  const steps = session.steps.map((step) => {
    const stepId = createId('step');
    ids.set(step.id, stepId);
    const copy = createStep({ ...step, id: stepId, frame: { before: null, after: null } });
    for (const asset of stepFrameAssets(step)) {
      const frame = sourceFrames[asset.key];
      if (!frame && asset.frameId && !allowMissing) throw new Error('A project screenshot is missing.');
      if (frame) frames[asset.key.replace(step.id, stepId)] = frame;
      setStepFrameId(copy, asset, null);
      if (!frame && asset.role === 'before' && asset.frameId) copy.captureStatus = 'missing';
    }
    return copy;
  });
  return { session: { ...session, id, steps, tracks: remapSceneReferences(session.tracks, ids), script: remapSceneReferences(session.script, ids) }, frames };
}

/** Files re-key steps for local storage. Their lineage IDs survive each handoff. */
export function projectChanges(incoming, local) {
  const key = (step) => step.originId || step.id;
  const incomingKeys = incoming.steps.map(key);
  const localKeys = local.steps.map(key);
  const data = ({ id, originId, frameId, afterFrameId, captureMutationId, frame, ...step }) => JSON.stringify(sortFields({
    ...step,
    label: redactText(step.label),
    note: redactText(step.note),
    calloutTitle: redactText(step.calloutTitle),
    calloutBody: redactText(step.calloutBody),
    regions: step.regions.map(({ baked, ...region }) => region),
    annotations: step.annotations.map((item) => ({ ...item, label: redactText(item.label) })),
  }));
  const previous = new Map(local.steps.map((step) => [key(step), data(step)]));
  const current = new Set(incomingKeys);
  const sharedOrder = (keys, other) => keys.filter((id) => other.has(id)).join(',');
  return {
    added: incomingKeys.filter((id) => !previous.has(id)).length,
    removed: localKeys.filter((id) => !current.has(id)).length,
    edited: incoming.steps.filter((step) => previous.has(key(step)) && previous.get(key(step)) !== data(step)).length,
    reordered: sharedOrder(incomingKeys, previous) !== sharedOrder(localKeys, current),
    settings: JSON.stringify(sortFields([incoming.title, incoming.description, incoming.director, incoming.stageStyle, incoming.motion]))
      !== JSON.stringify(sortFields([local.title, local.description, local.director, local.stageStyle, local.motion])),
  };
}

function sortFields(value) {
  if (Array.isArray(value)) return value.map(sortFields);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortFields(value[key])]));
}

export function appendProjectSteps(session, source, sourceFrames) {
  if (!source.steps.length) throw new Error('The source project has no steps.');
  if (session.steps.length + source.steps.length > MAX_STEPS) throw new Error(`A project can contain up to ${MAX_STEPS} steps.`);
  const frames = {};
  const appended = source.steps.map((step) => {
    const id = createId('step');
    const frame = sourceFrames[step.id];
    if (!frame && step.frameId) throw new Error('A project screenshot is missing.');
    if (frame) frames[id] = frame;
    return createStep({ ...step, id, originId: id, frameId: null });
  });
  return { session: { ...session, steps: [...session.steps, ...appended] }, frames, appended };
}
