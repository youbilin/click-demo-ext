import { WORKFLOW_PRESET_IDS } from '../core/model.js';
import { getWorkflowPreset, workflowSettings } from '../core/workflow-presets.js';

export function createOnboardingController({ api, tr, toast, hasProject, applyPreset, startRecording, loadSample }) {
  const dialog = document.getElementById('onboarding-dialog');
  const hosts = [...document.querySelectorAll('[data-workflow-choices]')];
  const apply = document.getElementById('workflow-apply-btn');
  let selected = 'product';
  let busy = false;

  function render() {
    for (const host of hosts) {
      host.replaceChildren();
      for (const id of WORKFLOW_PRESET_IDS) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'workflow-choice';
        button.dataset.workflow = id;
        button.setAttribute('aria-pressed', String(id === selected));
        button.disabled = busy;
        const title = document.createElement('strong');
        title.textContent = tr('workflow_' + id);
        const note = document.createElement('span');
        note.textContent = tr('workflow_' + id + '_desc');
        button.append(title, note);
        button.addEventListener('click', () => choose(id));
        host.append(button);
      }
    }
    if (apply) apply.disabled = busy || !hasProject();
    document.querySelectorAll('[data-workflow-current]').forEach((node) => {
      node.textContent = tr('workflowDefault', { name: tr('workflow_' + selected) });
    });
  }

  async function choose(id) {
    if (busy) return;
    busy = true;
    render();
    try {
      const result = await api.send('SET_SETTINGS', { patch: workflowSettings(id) });
      if (!result?.ok) throw new Error(result?.message || tr('toastSaveFailed'));
      selected = id;
      toast(tr('workflowDefault', { name: tr('workflow_' + id) }));
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      busy = false;
      render();
    }
  }

  function open() {
    render();
    if (!dialog.open) dialog.showModal();
  }

  async function dismiss() {
    dialog.close();
    const result = await api.send('SET_SETTINGS', { patch: { onboardingComplete: true } });
    if (result?.ok) document.getElementById('welcome-guidance').hidden = true;
  }

  document.querySelectorAll('[data-open-guide]').forEach((button) => button.addEventListener('click', open));
  document.getElementById('guide-close-btn').addEventListener('click', dismiss);
  document.getElementById('welcome-guide-dismiss').addEventListener('click', dismiss);
  dialog.addEventListener('cancel', () => { void dismiss(); });
  document.getElementById('guide-record-btn').addEventListener('click', async () => {
    if (busy) return;
    dialog.close();
    await startRecording();
  });
  document.getElementById('guide-sample-btn').addEventListener('click', async () => {
    if (busy) return;
    dialog.close();
    await loadSample();
  });
  apply.addEventListener('click', async () => {
    if (busy || !hasProject()) return;
    busy = true;
    render();
    try {
      await applyPreset(getWorkflowPreset(selected));
      toast(tr('presetApplied'));
      dialog.close();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      busy = false;
      render();
    }
  });

  return {
    open, render,
    async initialize(settings = {}) {
      selected = getWorkflowPreset(settings.workflowPreset).id;
      document.getElementById('welcome-guidance').hidden = settings.onboardingComplete === true;
      render();
      // Store a shared, validated native style on the first Studio launch as well.
      if (!settings.workflowStyle) await api.send('SET_SETTINGS', { patch: workflowSettings(selected) });
    },
  };
}
