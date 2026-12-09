import { createSession, MAX_STEPS } from '../core/model.js';
import {
  advanceProject,
  appendProjectSteps,
  compareProjectVersions,
  copyProjectFrames,
  matchesProjectBase,
  newProjectCopy,
  projectChanges,
  projectSaveBase,
} from '../core/project-versions.js';
import { parseImportedBundle } from '../core/storage.js';

export function createProjectController({ api, getCurrent, ensureSaved, onChanged, tr, toast, formatDate, isDesktop }) {
  const dialog = document.getElementById('project-dialog');
  const title = document.getElementById('project-dialog-title');
  const body = document.getElementById('project-dialog-body');
  const actions = document.getElementById('project-dialog-actions');
  const close = document.getElementById('project-dialog-close');
  const error = document.getElementById('project-dialog-error');
  let busy = false;

  async function request(type, args) {
    const result = await api.send(type, args);
    if (!result?.ok) throw new Error(result?.message || result?.reason || tr('projectError'));
    return result;
  }

  async function read(id) {
    return createSession((await request('GET_SESSION', { id })).session);
  }

  async function withFrames(session) {
    if (session.steps.some((step) => step.ocrStatus === 'pending')) throw new Error(tr('toastOcrPending'));
    const { frames } = await request(isDesktop() ? 'GET_PROJECT_FRAMES' : 'GET_SESSION_FRAMES', { id: session.id });
    if (!matchesProjectBase(await read(session.id), { ...projectSaveBase(session), exact: true })) {
      throw new Error(tr('projectChanged'));
    }
    return { session, frames };
  }

  const getVersions = async (id) => (await request('LIST_PROJECT_VERSIONS', { id })).versions;

  const commit = (session, entries) => request('COMMIT_PROJECT', {
    guard: session ? { id: session.id, base: { ...projectSaveBase(session), exact: true } } : null,
    entries,
  });

  async function checkpointEntry(session, versions) {
    if (versions.some((row) => row.revisionId === session.revisionId)) return [];
    const { frames } = await withFrames(session);
    const version = session.revisionId ? session : advanceProject(session);
    return [copyProjectFrames({ ...version, historyOf: session.id }, frames, undefined, { allowMissing: true })];
  }

  async function saveCheckpoint(session) {
    const entries = await checkpointEntry(session, await getVersions(session.id));
    if (entries.length) await commit(session, entries);
  }

  function paragraph(text, parent = body) {
    const p = document.createElement('p');
    p.textContent = text;
    parent.append(p);
    return p;
  }

  function action(key, handler, { primary = false, parent = actions, name, disabled = false } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'btn primary' : 'btn';
    button.dataset.projectAction = name || key;
    button.textContent = tr(key);
    button.disabled = disabled;
    button.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      dialog.inert = true;
      dialog.setAttribute('aria-busy', 'true');
      error.hidden = true;
      try {
        await handler();
      } catch (cause) {
        error.textContent = cause.message;
        error.hidden = false;
      } finally {
        busy = false;
        dialog.inert = false;
        dialog.removeAttribute('aria-busy');
        if (dialog.open && document.activeElement === document.body) (button.isConnected ? button : close).focus();
      }
    });
    parent.append(button);
  }

  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  close.addEventListener('click', () => dialog.close());

  function reset(key) {
    title.textContent = tr(key);
    body.replaceChildren();
    actions.replaceChildren();
    error.hidden = true;
  }

  function show() {
    if (!dialog.open) dialog.showModal();
  }

  async function finish(message, id) {
    dialog.close();
    if (id) await onChanged(id);
    toast(tr(message));
  }

  function describe(session) {
    const sources = [...new Set(session.steps.map((step) => step.source).filter(Boolean))];
    const labels = sources.map((source) => tr(source === 'desktop' ? 'sourceDesktop' : 'sourceBrowser')).join(' / ');
    return tr('projectDetails', { n: session.steps.length, date: formatDate(session.updatedAt), source: labels || tr('projectUnknownSource') });
  }

  async function append(target, source) {
    const merged = appendProjectSteps(target, source.session, source.frames);
    const backup = await checkpointEntry(target, await getVersions(target.id));
    const base = target.revisionId ? target : { ...backup[0].session, historyOf: null };
    const saved = advanceProject({ ...merged.session, updatedAt: Date.now() }, base);
    await commit(target, [...backup, { session: saved, frames: merged.frames }]);
    await finish('projectAppended', target.id);
  }

  async function previewImport(raw) {
    const incoming = parseImportedBundle(raw);
    const target = await ensureSaved();
    const { sessions } = await request('LIST_SESSIONS');
    const match = sessions.find((row) => row.projectId === incoming.session.projectId);
    const local = match ? await read(match.id) : null;
    const versions = local ? await getVersions(local.id) : [];
    const relationship = compareProjectVersions(incoming.session, local);
    const archived = versions.some((row) => row.revisionId === incoming.session.revisionId);
    const status = archived && relationship !== 'duplicate' && relationship !== 'older' ? 'archived' : relationship;

    reset('projectImportTitle');
    const heading = document.createElement('h3');
    heading.textContent = incoming.session.title;
    body.append(heading);
    paragraph(describe(incoming.session));
    paragraph(tr('projectImport_' + status));
    if (local && status !== 'duplicate' && status !== 'archived') {
      const changes = projectChanges(incoming.session, local);
      paragraph(tr('projectDiff', changes));
      if (changes.reordered) paragraph(tr('projectDiffOrder'));
      if (changes.settings) paragraph(tr('projectDiffSettings'));
    }

    if (status === 'unrelated') {
      action('projectImportNew', async () => {
        const session = incoming.session.revisionId ? incoming.session : newProjectCopy(incoming.session);
        await commit(null, [{ ...incoming, session }]);
        await finish('projectImported', session.id);
      }, { name: 'import', primary: true });
    } else {
      action('projectOpenLocal', () => finish('projectOpened', local.id), { name: 'open-local' });
      action('projectImportCopy', async () => {
        const session = newProjectCopy(incoming.session);
        await commit(null, [{ ...incoming, session }]);
        await finish('projectImported', session.id);
      }, { name: 'copy' });
    }
    if (status === 'update') {
      action('projectImportUpdate', async () => {
        const backup = await checkpointEntry(local, await getVersions(local.id));
        const next = { ...incoming.session, id: local.id, createdAt: local.createdAt, updatedAt: Date.now() };
        await commit(local, [...backup, { session: next, frames: incoming.frames, replaceFrames: true }]);
        await finish('projectUpdated', local.id);
      }, { name: 'update', primary: true });
    }
    if (!archived && (status === 'conflict' || status === 'older')) {
      action('projectKeepVersion', async () => {
        await commit(local, [{ ...incoming, session: { ...incoming.session, historyOf: local.id } }]);
        await finish('projectVersionSaved', local.id);
      }, { name: 'keep', primary: true });
    }
    if (target && incoming.session.steps.length && incoming.session.steps.length + target.steps.length <= MAX_STEPS) {
      action('projectAppendTo', () => append(target, incoming), { name: 'append' });
      paragraph(tr('projectAppendTarget', { title: target.title }));
    }
    show();
  }

  async function showHistory() {
    const active = getCurrent();
    if (!active) return;
    const session = await ensureSaved();
    const rows = await getVersions(session.id);
    reset('projectHistory');
    paragraph(session.title);
    paragraph(tr('projectCurrentVersion', { date: formatDate(session.updatedAt) }));
    if (!rows.some((row) => row.revisionId === session.revisionId)) {
      action('projectSaveVersion', async () => {
        await saveCheckpoint(await ensureSaved({ versioned: true }));
        await showHistory();
        toast(tr('projectVersionSaved'));
      }, { name: 'checkpoint', primary: true });
    }
    if (!rows.length) paragraph(tr('projectNoVersions'));
    for (const row of rows) {
      const item = document.createElement('div');
      item.className = 'project-row';
      item.dataset.revision = row.revisionId;
      paragraph(tr('projectVersionRow', { title: row.title, n: row.stepCount, date: formatDate(row.updatedAt) }), item);
      if (row.revisionId === session.revisionId) {
        paragraph(tr('projectCurrent'), item);
      } else {
        action('projectRestore', async () => {
          const snapshot = await withFrames(await read(row.id));
          const backup = await checkpointEntry(session, await getVersions(session.id));
          const restored = copyProjectFrames(snapshot.session, snapshot.frames, session.id);
          const base = { ...session, ancestors: [...snapshot.session.ancestors, snapshot.session.revisionId, ...session.ancestors] };
          restored.session = advanceProject({
            ...restored.session, createdAt: session.createdAt, updatedAt: Date.now(),
          }, base);
          await commit(session, [...backup, { ...restored, replaceFrames: true }]);
          await finish('projectRestored', session.id);
        }, { parent: item, name: 'restore' });
      }
      body.append(item);
    }
    show();
  }

  async function showAppend() {
    if (!getCurrent()) return;
    const target = await ensureSaved();
    const { sessions } = await request('LIST_SESSIONS');
    reset('projectAppend');
    paragraph(tr('projectAppendTarget', { title: target.title }));
    const others = sessions.filter((row) => row.id !== target.id && row.stepCount > 0);
    if (!others.length) paragraph(tr('projectAppendEmpty'));
    for (const row of others) {
      const item = document.createElement('div');
      item.className = 'project-row';
      item.dataset.sessionId = row.id;
      paragraph(tr('projectVersionRow', { title: row.title, n: row.stepCount, date: formatDate(row.updatedAt) }), item);
      const tooLarge = row.stepCount + target.steps.length > MAX_STEPS;
      action(tooLarge ? 'projectAppendLimit' : 'projectAppendSteps',
        async () => append(target, await withFrames(await read(row.id))),
        { parent: item, name: 'append-local', disabled: tooLarge });
      body.append(item);
    }
    show();
  }

  function bind(id, handler) {
    document.getElementById(id)?.addEventListener('click', () => {
      handler().catch((cause) => toast(tr('projectError') + ' ' + cause.message, 'error', 5000));
    });
  }
  bind('project-history-btn', showHistory);
  bind('project-append-btn', showAppend);

  return { previewImport, saveCheckpoint, checkpointEntries: async (session) => checkpointEntry(session, await getVersions(session.id)), ensureVersion: () => ensureSaved({ versioned: true }) };
}
