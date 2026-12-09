/**
 * Desktop Workspace & Tray settings modal controller for ClickVideo Studio.
 *
 * Manages local workspace directory switching, close-to-tray, Windows autostart,
 * global recording shortcut rebinding, and shortcut conflict warnings.
 */

export function formatShortcutWarnings(warnings, fallback) {
  const names = (Array.isArray(warnings) ? warnings : []).map((warning) => {
    if (typeof warning !== 'string') return '';
    return warning.match(/^([a-z0-9]+(?:\+[a-z0-9]+)+|F(?:[1-9]|1\d|2[0-4]))(?=\s*\(|$)/i)?.[1] || '';
  }).filter(Boolean);
  return [...new Set(names)].join(' · ') || fallback;
}

export function createDesktopSettingsModalController({
  el,
  api,
  tr,
  toast,
  beforeInstall = async () => true,
}) {
  api.subscribeUpdateProgress?.((progress) => {
    if (!el.dsUpdateStatus) return;
    if (progress?.stage === 'installing') el.dsUpdateStatus.textContent = tr('updateApplying');
    else if (progress?.total > 0) el.dsUpdateStatus.textContent = tr('updateDownloading', {
      percent: Math.min(100, Math.round(progress.downloaded / progress.total * 100)),
    });
  });
  function fillDesktopConfigForm(cfg, warnings = []) {
    if (!cfg) return;
    if (el.dsWorkspaceDir) el.dsWorkspaceDir.value = cfg.workspaceDir || '';
    if (el.dsCloseTray) el.dsCloseTray.checked = cfg.closeToTray !== false;
    if (el.dsAutostart) el.dsAutostart.checked = Boolean(cfg.autostart);
    if (el.dsShortcut) el.dsShortcut.value = cfg.recordShortcut || 'Alt+Shift+R';
    if (el.dsShortcutWarning) {
      if (Array.isArray(warnings) && warnings.length) {
        el.dsShortcutWarning.hidden = false;
        el.dsShortcutWarning.textContent = tr('shortcutConflictBanner', {
          list: formatShortcutWarnings(warnings, tr('shortcutConflictFallback')),
        });
      } else {
        el.dsShortcutWarning.hidden = true;
        el.dsShortcutWarning.textContent = '';
      }
    }
  }

  async function open() {
    if (!el.desktopModal) return;
    const res = await api.send('GET_DESKTOP_CONFIG');
    if (!res?.ok) {
      toast(res?.message || 'Could not load desktop settings.', 'error');
      return;
    }
    fillDesktopConfigForm(res.config, res.shortcutWarnings || []);
    if (el.dsVersion) el.dsVersion.textContent = res.version || '';
    el.desktopModal.hidden = false;
  }

  function close() {
    if (el.desktopModal) el.desktopModal.hidden = true;
  }

  el.desktopSettingsBtn?.addEventListener('click', () => {
    open().catch(() => {});
  });
  el.dsXBtn?.addEventListener('click', close);
  el.dsCloseBtn?.addEventListener('click', close);
  el.desktopModal?.addEventListener('click', (event) => {
    if (event.target === el.desktopModal) close();
  });

  el.dsPickDirBtn?.addEventListener('click', async () => {
    const res = await api.send('PICK_WORKSPACE_DIR');
    if (res?.cancelled) return;
    if (!res?.ok) {
      toast(res?.message || 'Could not update workspace directory.', 'error');
      return;
    }
    fillDesktopConfigForm(res.config);
  });

  el.dsOpenDirBtn?.addEventListener('click', async () => {
    const res = await api.send('OPEN_WORKSPACE_FOLDER');
    if (!res?.ok) toast(res?.message || 'Could not open workspace folder.', 'error');
  });

  el.dsSaveBtn?.addEventListener('click', async () => {
    const patch = {
      closeToTray: Boolean(el.dsCloseTray?.checked),
      autostart: Boolean(el.dsAutostart?.checked),
      recordShortcut: String(el.dsShortcut?.value || '').trim() || 'Alt+Shift+R',
    };
    const res = await api.send('SET_DESKTOP_CONFIG', { patch });
    if (!res?.ok) {
      if (res?.reason === 'shortcut_error') {
        console.warn('[ClickVideo] Shortcut registration failed:', res.message);
        toast(tr('toastShortcutConflict', {
          list: formatShortcutWarnings([`${patch.recordShortcut} (${res.message})`], tr('shortcutConflictFallback')),
        }), 'error', 5000);
      } else {
        toast(res?.message || 'Could not save desktop settings.', 'error', 5000);
      }
      return;
    }
    fillDesktopConfigForm(res.config, []);
    close();
    toast(tr('toastDesktopSaved'));
  });

  el.dsQuitBtn?.addEventListener('click', async () => {
    await api.send('QUIT_APP');
  });

  el.dsCheckUpdate?.addEventListener('click', async () => {
    el.dsCheckUpdate.disabled = true;
    if (el.dsUpdateStatus) el.dsUpdateStatus.textContent = tr('updateChecking');
    try {
      const res = await api.send('CHECK_UPDATE');
      if (el.dsInstallUpdate) el.dsInstallUpdate.hidden = !res?.ok || !res.update;
      if (el.dsUpdateStatus) el.dsUpdateStatus.textContent = !res?.ok
        ? `${tr('updateCheckFailed')} ${res?.message || ''}`
        : res.update ? tr('updateAvailable', { version: res.update.version }) : tr('updateCurrent');
    } catch (error) {
      if (el.dsUpdateStatus) el.dsUpdateStatus.textContent = `${tr('updateCheckFailed')} ${error.message}`;
    } finally { el.dsCheckUpdate.disabled = false; }
  });

  el.dsInstallUpdate?.addEventListener('click', async () => {
    if (!(await beforeInstall())) { toast(tr('projectUnsaved'), 'error'); return; }
    if (!window.confirm(tr('updateInstallConfirm'))) return;
    el.dsInstallUpdate.disabled = true;
    if (el.dsCheckUpdate) el.dsCheckUpdate.disabled = true;
    if (el.dsUpdateStatus) el.dsUpdateStatus.textContent = tr('updateInstalling');
    try {
      const res = await api.send('INSTALL_UPDATE');
      if (!res?.ok && el.dsUpdateStatus) el.dsUpdateStatus.textContent = res?.message || tr('updateCheckFailed');
    } catch (error) {
      if (el.dsUpdateStatus) el.dsUpdateStatus.textContent = error.message || tr('updateCheckFailed');
    } finally {
      el.dsInstallUpdate.disabled = false;
      if (el.dsCheckUpdate) el.dsCheckUpdate.disabled = false;
    }
  });

  return { open, close, fillDesktopConfigForm };
}
