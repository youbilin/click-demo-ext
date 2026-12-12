import { randomUUID } from 'node:crypto';
import { bridgeRequest } from './bridge/client.mjs';

// One live operator per recorder. Only counters and operator reports are observed here.
const flows = new Map();
export async function desktopFlow({ configDir, sessionId, scope, workflow, flowId, index, observation, visible, signal }) {
  const state = await bridgeRequest('/v1/desktop/recording', { configDir, method: 'POST', body: { action: 'status' } });
  signal?.throwIfAborted();
  if (!state.recording || state.paused || state.sessionId !== sessionId || !sessionId) throw new Error('Check the active, unpaused recording session.');
  const key = JSON.stringify([configDir, sessionId]);
  let flow = flows.get(key);
  if (workflow) {
    if (flowId || index != null || observation != null || visible != null || !scope || flow) throw new Error('Start once with scope and workflow. Resume with sessionId.');
    const video = state.captureMode === `video:${scope}`;
    if ((!video && state.captureMode !== scope) || workflow.some(s => s.kind !== (video ? 'continuous' : 'desktop') ||
      s.access !== 'available' || !s.action.trim() || !s.result.trim())) throw new Error('Resolve access and match the active native scope and mode first.');
    if (flows.size >= 32) flows.delete(flows.keys().next().value);
    flow = { id: randomUUID(), mode: state.captureMode, video, workflow, count: state.stepCount, reports: [], attempts: 0, pending: null };
    flows.set(key, flow);
  }
  if (!flow || flow.mode !== state.captureMode || (flowId && flow.id !== flowId)) throw new Error('Unknown or stale desktop flow.');
  if (observation != null || visible != null || index != null) {
    if (flow.id !== flowId || index !== flow.reports.length || !flow.workflow[index] || !observation?.trim() || typeof visible !== 'boolean') {
      throw new Error('Report the current flowId, index, observed outcome and visibility.');
    }
    if (!visible) {
      flow.pending = null;
      flow.attempts++;
      flow.count = state.stepCount;
    } else flow.pending = { index, observation };
  }
  // A status poll may finish an observed action once its native frame arrives.
  if (flow.pending && (flow.video || state.stepCount > flow.count)) {
    flow.reports.push({ ...flow.pending, stepCount: state.stepCount, retries: flow.attempts });
    flow.pending = null;
    flow.attempts = 0;
    flow.count = state.stepCount;
  }
  const cursor = flow.reports.length;
  let next = 'perform';
  if (cursor === flow.workflow.length) next = 'stop-and-review';
  else if (flow.pending) next = 'await-capture';
  else if (flow.attempts >= 2) next = 'request-help';
  else if (flow.attempts) next = 'inspect-before-retry';
  return { flowId: flow.id, sessionId, index: cursor, current: flow.workflow[cursor] ?? null,
    next, stepCount: state.stepCount, reports: flow.reports, requiresPixelReview: true };
}
