import { createSession, MAX_STEPS } from '../core/model.js';
import { advanceProject, matchesProjectBase, projectSaveBase } from '../core/project-versions.js';

export function createRecordingActions({ api, tr, toast, getSession, getStep, isBusy, ensureVersion, saveCheckpoint, startRecording, selectTarget, replaceCapture, isDesktop, canRecord }) {
  const continueButton = document.getElementById('continue-recording-btn');
  const retakeButton = document.getElementById('retake-step-btn');
  const applyButton = document.getElementById('retake-apply-btn');
  const dialog = document.getElementById('retake-dialog');
  const body = document.getElementById('retake-dialog-body');
  const error = document.getElementById('retake-dialog-error');
  const keep = document.getElementById('retake-keep-btn');
  let sourceId = null;
  let busy = false;
  let refreshRevision = 0;

  async function request(type, extra) {
    const result = await api.send(type, extra);
    if (!result?.ok) throw new Error(result?.message || result?.reason || tr('projectError'));
    return result;
  }

  function render() {
    const session = getSession();
    const supported = canRecord();
    continueButton.hidden = !supported;
    retakeButton.hidden = !supported;
    const unavailable = busy || isBusy() || !session || session.archivedAt || session.steps.some((step) => step.ocrStatus === 'pending');
    continueButton.disabled = !supported || unavailable || session.steps.length >= MAX_STEPS;
    retakeButton.disabled = !supported || unavailable || !getStep();
    applyButton.hidden = !session?.retakeTarget || session.retakeTarget.applied;
    applyButton.disabled = unavailable;
  }

  async function begin(kind) {
    if (busy || isBusy() || !canRecord()) return;
    busy = true;
    render();
    try {
      const session = await ensureVersion();
      const step = getStep();
      if (kind === 'retake' && !step) throw new Error(tr('projectNoSteps'));
      await saveCheckpoint(session);
      const base = projectSaveBase(session);
      await startRecording(kind === 'continue'
        ? { resumeProjectId: session.id, resumeBase: base }
        : { retakeTarget: { sessionId: session.id, stepId: step.id, base }, title: tr('retakeSourceTitle', { title: session.title }) });
    } catch (cause) {
      toast(cause.message, 'error', 6500);
    } finally {
      busy = false;
      render();
    }
  }

  async function markSource(source, target) {
    const next = advanceProject({ ...source, retakeTarget: target, updatedAt: Date.now() }, source);
    return request('COMMIT_PROJECT', { guard: { id: source.id, base: { ...projectSaveBase(source), exact: true } }, entries: [{ session: next }] });
  }

  async function refresh() {
    const revision = ++refreshRevision;
    body.replaceChildren();
    error.hidden = true;
    const source = createSession((await request('GET_SESSION', { id: sourceId })).session);
    if (!source.retakeTarget || source.retakeTarget.applied) { dialog.close(); return; }
    const target = source.retakeTarget;
    const project = createSession((await request('GET_SESSION', { id: target.sessionId })).session);
    if (!matchesProjectBase(project, { ...target.base, exact: true })) throw new Error(tr('projectChanged'));
    const original = project.steps.find((step) => step.id === target.stepId);
    if (!original) throw new Error(tr('projectChanged'));
    const frames = (await request(isDesktop() ? 'GET_PROJECT_FRAMES' : 'GET_SESSION_FRAMES', { id: source.id })).frames;
    if (revision !== refreshRevision || !dialog.open) return;
    const heading = document.createElement('p');
    heading.textContent = tr('retakeTargetSummary', { title: project.title, step: original.label || tr('repairStep') });
    body.append(heading);
    for (const [index, step] of source.steps.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'repair-row retake-row';
      button.dataset.retakeSourceStep = step.id;
      button.disabled = busy || step.ocrStatus === 'pending' || !frames[step.id] || step.captureStatus === 'missing';
      const title = document.createElement('strong');
      title.textContent = `${index + 1}. ${step.label || tr('repairStep')}`;
      const note = document.createElement('span');
      note.textContent = step.ocrStatus === 'pending' ? tr('repair_pending') : !frames[step.id] ? tr('repair_missing') : tr('retakeUseFrame');
      button.append(title, note);
      button.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        dialog.inert = true;
        error.hidden = true;
        try {
          await selectTarget(target.sessionId, target.stepId);
          const applied = await replaceCapture(target, step, frames[step.id]);
          if (!applied) return;
          dialog.close();
          try { await markSource(source, { ...target, applied: true }); }
          catch { toast(tr('retakeSourceStatusFailed'), 'error', 7000); }
          toast(tr('retakeApplied'));
        } catch (cause) {
          error.textContent = cause.message;
          error.hidden = false;
        } finally {
          busy = false;
          dialog.inert = false;
          render();
        }
      });
      body.append(button);
    }
    if (!source.steps.length) body.append(document.createTextNode(tr('projectNoSteps')));
  }

  async function refreshSafely() {
    try { await refresh(); }
    catch (cause) { error.textContent = cause.message; error.hidden = false; }
  }

  async function showRetake(id = getSession()?.id) {
    if (!id || busy || isBusy()) return;
    sourceId = id;
    if (!dialog.open) dialog.showModal();
    await refreshSafely();
  }

  continueButton.addEventListener('click', () => begin('continue'));
  retakeButton.addEventListener('click', () => begin('retake'));
  applyButton.addEventListener('click', () => showRetake());
  document.getElementById('retake-dialog-close').addEventListener('click', () => dialog.close());
  document.getElementById('retake-refresh-btn').addEventListener('click', refreshSafely);
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  keep.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    dialog.inert = true;
    error.hidden = true;
    try {
      const source = createSession((await request('GET_SESSION', { id: sourceId })).session);
      await markSource(source, null);
      dialog.close();
      await selectTarget(source.id);
      render();
    } catch (cause) { error.textContent = cause.message; error.hidden = false; }
    finally { busy = false; dialog.inert = false; render(); }
  });

  return { render, showRetake, refreshIfOpen: () => { if (dialog.open && !busy) void refreshSafely(); } };
}
