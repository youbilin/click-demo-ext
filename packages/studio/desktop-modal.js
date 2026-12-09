/**
 * Desktop Workspace & Tray settings modal controller for ClickVideo Studio.
 *
 * Manages local workspace directory switching, close-to-tray, Windows autostart,
 * global recording shortcut rebinding, and shortcut conflict warnings.
 */

export function createDesktopSettingsModalController({
  el,
  api,
  tr,
  toast,
}) {
  function fillDesktopConfigForm(cfg, warnings = []) {
    if (!cfg) return;
    if (el.dsWorkspaceDir) el.dsWorkspaceDir.value = cfg.workspaceDir || '';
    if (el.dsCloseTray) el.dsCloseTray.checked = cfg.closeToTray !== false;
    if (el.dsAutostart) el.dsAutostart.checked = Boolean(cfg.autostart);
    if (el.dsShortcut) el.dsShortcut.value = cfg.recordShortcut || 'Alt+Shift+R';
    if (el.dsShortcutWarning) {
      if (Array.isArray(warnings) && warnings.length) {
        el.dsShortcutWarning.hidden = false;
        el.dsShortcutWarning.textContent = tr('shortcutConflictBanner', { list: warnings.join(' · ') });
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
      toast(res?.message || 'Could not save desktop settings.', 'error', 5000);
      return;
    }
    fillDesktopConfigForm(res.config, []);
    close();
    toast(tr('toastDesktopSaved'));
  });

  el.dsQuitBtn?.addEventListener('click', async () => {
    await api.send('QUIT_APP');
  });

  return { open, close, fillDesktopConfigForm };
}
