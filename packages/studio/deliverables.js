import { BATCH_FORMATS, MAX_EXPORT_PRESETS, makeExportPreset, normalizeExportPresets } from '../core/export-presets.js';

const labels = { html: 'batchHtml', mp4: 'batchMp4', markdown: 'batchMarkdown' };

export function createDeliverablesController({ api, tr, toast, readExportSettings, applyPreset, download, runBatch }) {
  const dialog = document.getElementById('deliverables-dialog');
  const title = document.getElementById('deliverables-title');
  const body = document.getElementById('deliverables-body');
  const actions = document.getElementById('deliverables-actions');
  const close = document.getElementById('deliverables-close');
  const error = document.getElementById('deliverables-error');
  let formats = [...BATCH_FORMATS];
  let busy = false;

  function reset(key) {
    title.textContent = tr(key);
    body.replaceChildren();
    actions.replaceChildren();
    error.hidden = true;
  }

  function show() {
    if (!dialog.open) dialog.showModal();
  }

  function displayError(cause) {
    if (!dialog.open) {
      toast(cause.message, 'error', 5000);
      return;
    }
    error.textContent = cause.message;
    error.hidden = false;
  }

  async function perform(handler) {
    if (busy) return;
    busy = true;
    dialog.inert = true;
    dialog.setAttribute('aria-busy', 'true');
    error.hidden = true;
    try {
      await handler();
    } catch (cause) {
      displayError(cause);
    } finally {
      busy = false;
      dialog.inert = false;
      dialog.removeAttribute('aria-busy');
      if (dialog.open && !dialog.contains(document.activeElement)) close.focus();
    }
  }

  function button(key, handler, { parent = actions, primary = false, name } = {}) {
    const element = document.createElement('button');
    element.className = primary ? 'btn primary' : 'btn';
    element.type = 'button';
    element.textContent = tr(key);
    element.dataset.deliverableAction = name || key;
    element.addEventListener('click', handler);
    parent.append(element);
    return element;
  }

  async function request(type, args) {
    const result = await api.send(type, args);
    if (!result?.ok) throw new Error(result?.message || result?.reason || tr('presetError'));
    return result;
  }

  async function getPresets() {
    const { settings } = await request('GET_SETTINGS');
    return normalizeExportPresets(settings?.brandPresets);
  }

  const savePresets = (brandPresets) => request('SET_SETTINGS', { patch: { brandPresets } });

  async function showPresets() {
    const presets = await getPresets();
    reset('brandPresets');
    const form = document.createElement('form');
    form.className = 'preset-form';
    const label = document.createElement('label');
    label.className = 'field';
    const prompt = document.createElement('span');
    prompt.textContent = tr('presetName');
    const input = document.createElement('input');
    input.id = 'export-preset-name';
    input.type = 'text';
    input.required = true;
    input.maxLength = 60;
    label.append(prompt, input);
    form.append(label);
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn primary';
    submit.textContent = tr('presetSave');
    form.append(submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void perform(async () => {
        const existing = await getPresets();
        const preset = makeExportPreset(input.value, { ...readExportSettings(), formats });
        if (!preset.name) throw new Error(tr('presetName'));
        if (existing.some((row) => row.name.toLowerCase() === preset.name.toLowerCase())) throw new Error(tr('presetDuplicate'));
        if (existing.length >= MAX_EXPORT_PRESETS) throw new Error(tr('presetLimit'));
        await savePresets([...existing, preset]);
        await showPresets();
        toast(tr('presetSaved'));
      });
    });
    body.append(form);
    if (!presets.length) {
      const note = document.createElement('p');
      note.textContent = tr('presetEmpty');
      body.append(note);
    }

    for (const preset of presets) {
      const row = document.createElement('div');
      row.className = 'project-row';
      const name = document.createElement('p');
      name.textContent = preset.name;
      row.append(name);
      button('presetApply', () => void perform(async () => {
        await applyPreset(preset);
        formats = preset.formats.length ? preset.formats : [...BATCH_FORMATS];
        dialog.close();
        toast(tr('presetApplied'));
      }), { parent: row, name: 'preset-apply' });
      button('presetDelete', () => void perform(async () => {
        if (!window.confirm(tr('presetRemove', { name: preset.name }))) return;
        await savePresets((await getPresets()).filter((row) => row.id !== preset.id));
        await showPresets();
      }), { parent: row, name: 'preset-delete' });
      body.append(row);
    }

    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'application/json,.json';
    picker.hidden = true;
    body.append(picker);
    button('presetImport', () => picker.click());
    picker.addEventListener('change', () => void perform(async () => {
      const file = picker.files?.[0];
      if (!file) return;
      picker.value = '';
      const bundle = JSON.parse(await file.text());
      if (bundle?.format !== 'clickdemo-presets' || bundle.version !== 1 || !Array.isArray(bundle.presets)) {
        throw new Error(tr('presetInvalid'));
      }
      const existing = await getPresets();
      const names = new Set(existing.map((row) => row.name.toLowerCase()));
      const incoming = [];
      for (const preset of normalizeExportPresets(bundle.presets)) {
        const key = preset.name.toLowerCase();
        if (names.has(key)) continue;
        incoming.push(makeExportPreset(preset.name, preset));
        names.add(key);
      }
      if (existing.length + incoming.length > MAX_EXPORT_PRESETS) throw new Error(tr('presetLimit'));
      if (incoming.length) await savePresets([...existing, ...incoming]);
      await showPresets();
      toast(tr('presetImported', { n: incoming.length }));
    }));
    if (presets.length) {
      button('presetExport', () => void perform(async () => {
        const result = await download('clickdemo-presets.json',
          JSON.stringify({ format: 'clickdemo-presets', version: 1, presets: await getPresets() }, null, 2),
          'application/json');
        if (result?.ok === false && !result.cancelled) throw new Error(result.message || tr('presetError'));
      }));
    }
    show();
  }

  function showBatch() {
    reset('batchExport');
    const group = document.createElement('fieldset');
    group.className = 'batch-form';
    const legend = document.createElement('legend');
    legend.textContent = tr('batchExportInclude');
    group.append(legend);
    const supported = typeof VideoEncoder !== 'undefined';
    for (const format of BATCH_FORMATS) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = format;
      input.disabled = format === 'mp4' && !supported;
      input.checked = !input.disabled && formats.includes(format);
      label.append(input, ' ', tr(labels[format]));
      group.append(label);
    }
    body.append(group);
    if (!supported) {
      const note = document.createElement('p');
      note.textContent = tr('batchNoVideo');
      body.append(note);
    }
    button('batchCreate', () => {
      const selected = [...group.querySelectorAll('input:checked')].map((input) => input.value);
      if (!selected.length) {
        displayError(new Error(tr('batchSelectFormat')));
        return;
      }
      formats = selected;
      dialog.close();
      void runBatch(selected);
    }, { name: 'batch-create', primary: true });
    show();
  }

  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  return { showBatch, showPresets: () => showPresets().catch(displayError) };
}
