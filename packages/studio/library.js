import { createSession } from '../core/model.js';
import { archiveProject, filterProjects, MAX_BACKUP_BYTES } from '../core/project-library.js';
import { advanceProject, matchesProjectBase, projectSaveBase } from '../core/project-versions.js';
import { zipParts } from '../core/zip.js';

export function createLibraryController({ api, tr, toast, getRows, getCurrent, selectProject, reload,
  ensureSaved, perform, isBusy, platformKind, prepareBackup, saveFile, showProgress, setProgress, hideProgress, checkCancelled }) {
  const $ = (id) => document.getElementById(id);
  const list = $('session-list');
  const search = $('project-search');
  const selectionButton = $('select-projects-btn');
  const all = $('library-select-all');
  const backup = $('library-backup-btn');
  const archiveSelected = $('library-archive-selected-btn');
  const archiveCurrent = $('archive-project-btn');
  const cleanup = $('library-cleanup-btn');
  const selected = new Set();
  let view = 'active';
  let selecting = false;
  let busy = false;

  async function request(type, args = {}) {
    const result = await api.send(type, args);
    if (!result?.ok) throw new Error(result?.message || result?.reason || tr('projectError'));
    return result;
  }

  const visible = () => filterProjects(getRows(), { view, query: search.value });
  const unavailable = () => busy || isBusy();
  function controls() {
    const blocked = unavailable();
    const rows = visible();
    const count = rows.filter((row) => selected.has(row.id)).length;
    $('library-selection').hidden = !selecting;
    selectionButton.textContent = tr(selecting ? 'libraryDone' : 'librarySelect');
    selectionButton.setAttribute('aria-pressed', String(selecting));
    selectionButton.disabled = blocked;
    $('library-selected-count').textContent = tr('librarySelected', { n: selected.size });
    all.checked = rows.length > 0 && count === rows.length;
    all.indeterminate = count > 0 && count < rows.length;
    all.disabled = blocked || !rows.length;
    backup.disabled = archiveSelected.disabled = blocked || selected.size === 0;
    archiveSelected.textContent = tr(view === 'archived' ? 'libraryRestore' : 'libraryArchive');
    search.disabled = blocked;
    cleanup.disabled = blocked;
    archiveCurrent.disabled = blocked || !getCurrent();
    archiveCurrent.textContent = tr(getCurrent()?.archivedAt ? 'libraryRestore' : 'libraryArchive');
    document.querySelectorAll('[data-library-view]').forEach((button) => {
      const mode = button.dataset.libraryView;
      button.setAttribute('aria-pressed', String(mode === view));
      button.disabled = blocked;
      button.textContent = tr(mode === 'archived' ? 'libraryArchivedCount' : 'libraryActiveCount', {
        n: filterProjects(getRows(), { view: mode }).length,
      });
    });
  }

  function render() {
    const ids = new Set(getRows().map((row) => row.id));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    list.replaceChildren();
    const rows = visible();
    $('empty-state').hidden = rows.length > 0;
    $('empty-state').textContent = tr(search.value.trim() ? 'libraryNoMatches' : view === 'archived' ? 'libraryNoArchived' : 'emptyDemos');
    for (const item of rows) {
      const li = document.createElement('li');
      li.className = 'library-row';
      if (selecting) {
        const label = document.createElement('label');
        label.className = 'library-check';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = selected.has(item.id);
        checkbox.disabled = unavailable();
        checkbox.dataset.sessionSelection = item.id;
        checkbox.setAttribute('aria-label', tr('librarySelectProject', { title: item.title }));
        checkbox.addEventListener('change', () => {
          checkbox.checked ? selected.add(item.id) : selected.delete(item.id);
          controls();
        });
        label.append(checkbox);
        li.append(label);
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-item';
      button.dataset.sessionId = item.id;
      button.setAttribute('aria-current', String(getCurrent()?.id === item.id));
      const title = document.createElement('strong');
      title.textContent = item.title;
      const meta = document.createElement('span');
      meta.textContent = tr('stepsCount', { n: item.stepCount, s: item.stepCount === 1 ? '' : 's' });
      const date = document.createElement('time');
      date.dateTime = new Date(item.updatedAt || Date.now()).toISOString();
      date.textContent = new Date(item.updatedAt || Date.now()).toLocaleDateString(document.documentElement.lang, { month: 'short', day: 'numeric' });
      meta.append(' · ', date);
      button.append(title, meta);
      button.addEventListener('click', () => { if (!unavailable()) void selectProject(item.id); });
      li.append(button);
      list.append(li);
    }
    controls();
  }

  function reveal(id) {
    const row = getRows().find((item) => item.id === id);
    if (!row) return;
    const nextView = row.archivedAt ? 'archived' : 'active';
    if (nextView !== view) { selected.clear(); view = nextView; }
    if (!visible().some((item) => item.id === id)) search.value = '';
    render();
  }

  async function assertIdle() {
    if (platformKind() === 'web') return;
    const result = await request(platformKind() === 'desktop' ? 'GET_RECORDING_STATUS' : 'GET_STATUS');
    if (result.recording || result.pendingSave || result.snapshot?.recording || result.snapshot?.canRetry) throw new Error(tr('libraryRecordingActive'));
  }

  async function read(id) {
    return createSession((await request('GET_SESSION', { id })).session);
  }
  async function guardedSave(base, next) {
    return (await request('COMMIT_PROJECT', { guard: { id: base.id, base: { ...projectSaveBase(base), exact: true } }, entries: [{ session: next }] })).session;
  }

  async function run(operation, { progress = false } = {}) {
    if (unavailable()) return false;
    if (progress && !showProgress(tr('libraryBackingUp'))) return false;
    busy = true;
    controls();
    let result = false;
    try {
      result = await perform(async () => {
        await assertIdle();
        await ensureSaved();
        await operation();
      });
    } finally {
      busy = false;
      if (progress) hideProgress();
      await reload();
      controls();
    }
    return result;
  }

  async function archive(ids, archived) {
    let count = 0;
    const currentId = getCurrent()?.id;
    const done = await run(async () => {
      for (const id of ids) {
        const session = await read(id);
        try { await guardedSave(session, archiveProject(session, archived)); }
        catch (cause) { throw new Error(tr('libraryArchivePartial', { n: count }) + ' ' + cause.message); }
        count += 1;
      }
      if (ids.includes(currentId)) view = archived ? 'archived' : 'active';
      selected.clear();
    });
    if (count && currentId) await selectProject(currentId);
    if (done) toast(tr(archived ? 'libraryArchived' : 'libraryRestored', { n: count }));
    render();
  }

  async function backupSelected() {
    const ids = [...selected];
    await run(async () => {
      const entries = [];
      const summaries = [];
      let bytes = 0;
      for (const [index, id] of ids.entries()) {
        checkCancelled();
        let session = await read(id);
        if (!session.revisionId) session = createSession(await guardedSave(session, advanceProject(session)));
        const entry = await prepareBackup(session, index);
        if (!matchesProjectBase(await read(id), { ...projectSaveBase(session), exact: true })) throw new Error(tr('projectChanged'));
        bytes += entry.bytes;
        if (bytes > MAX_BACKUP_BYTES) throw new Error(tr('libraryBackupLimit'));
        entries.push({ name: entry.name, data: entry.data });
        summaries.push(entry.summary);
        setProgress((index + 1) / ids.length, tr('libraryBackupProgress', { n: index + 1, total: ids.length }));
      }
      entries.push({ name: 'backup-index.json', data: JSON.stringify({ format: 'clickvideo-library-backup', version: 1, createdAt: Date.now(), projects: summaries }, null, 2) });
      checkCancelled();
      const name = `clickvideo-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      const result = await saveFile(name, new Blob(zipParts(entries), { type: 'application/zip' }), 'application/zip');
      if (result?.ok === false && !result.cancelled) throw new Error(result.message || tr('projectError'));
      if (!result?.cancelled) toast(tr('libraryBackedUp', { n: ids.length }));
    }, { progress: true });
  }

  async function clean() {
    let stats;
    const done = await run(async () => { stats = (await request('CLEANUP_STORAGE')).cleanup; });
    if (done) toast(tr('libraryCleaned', { n: stats.removed, mb: (stats.bytes / 1024 / 1024).toFixed(1) }));
  }

  search.addEventListener('input', render);
  search.addEventListener('keydown', (event) => { if (event.key === 'Escape') { search.value = ''; render(); } });
  selectionButton.addEventListener('click', () => { selecting = !selecting; if (!selecting) selected.clear(); render(); });
  all.addEventListener('change', () => { for (const row of visible()) all.checked ? selected.add(row.id) : selected.delete(row.id); render(); });
  document.querySelectorAll('[data-library-view]').forEach((button) => button.addEventListener('click', () => { view = button.dataset.libraryView; selected.clear(); render(); }));
  archiveCurrent.addEventListener('click', () => { if (getCurrent()) void archive([getCurrent().id], !getCurrent().archivedAt); });
  archiveSelected.addEventListener('click', () => archive([...selected], view !== 'archived'));
  backup.addEventListener('click', backupSelected);
  cleanup.addEventListener('click', clean);
  return { render, reveal, visible, reset: () => { selected.clear(); search.value = ''; view = 'active'; render(); } };
}
