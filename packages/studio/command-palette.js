/**
 * Keyboard-first Command Palette controller (`Ctrl/Cmd + K`) for ClickVideo Studio.
 *
 * Keeps filtering logic pure (`filterCommands`) so both Studio runtime and Node unit
 * tests exercise identical multi-token matching.
 */

export function filterCommands(commands, query = '') {
  if (!Array.isArray(commands) || !commands.length) return [];
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return commands;
  const tokens = raw.split(/\s+/).filter(Boolean);
  return commands.filter((cmd) => {
    const haystack = `${cmd.title || ''} ${cmd.group || ''} ${cmd.keywords || ''} ${cmd.shortcut || ''}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function createCommandPalette({ overlay, input, list, emptyEl, getCommands }) {
  let activeIndex = 0;
  let visibleCommands = [];
  let prevFocus = null;

  function render() {
    if (!list) return;
    const all = typeof getCommands === 'function' ? getCommands() : [];
    visibleCommands = filterCommands(all, input?.value || '');
    activeIndex = Math.max(0, Math.min(activeIndex, visibleCommands.length - 1));
    list.innerHTML = '';

    if (!visibleCommands.length) {
      if (emptyEl) emptyEl.hidden = false;
      return;
    }
    if (emptyEl) emptyEl.hidden = true;

    visibleCommands.forEach((cmd, idx) => {
      const li = document.createElement('li');
      li.className = 'cmd-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', idx === activeIndex ? 'true' : 'false');
      li.dataset.cmdIndex = String(idx);

      if (cmd.group) {
        const grp = document.createElement('span');
        grp.className = 'cmd-group';
        grp.textContent = cmd.group;
        li.appendChild(grp);
      }

      const title = document.createElement('span');
      title.className = 'cmd-title';
      title.textContent = cmd.title;
      li.appendChild(title);

      if (cmd.shortcut) {
        const kbdWrap = document.createElement('span');
        kbdWrap.className = 'cmd-shortcuts';
        for (const key of String(cmd.shortcut).split('+')) {
          const kbd = document.createElement('kbd');
          kbd.className = 'cmd-kbd';
          kbd.textContent = key.trim();
          kbdWrap.appendChild(kbd);
        }
        li.appendChild(kbdWrap);
      }

      li.addEventListener('mouseenter', () => {
        if (activeIndex === idx) return;
        activeIndex = idx;
        syncActive();
      });
      li.addEventListener('click', (event) => {
        event.preventDefault();
        runIndex(idx);
      });
      list.appendChild(li);
    });
  }

  function syncActive() {
    if (!list) return;
    list.querySelectorAll('.cmd-item').forEach((item, idx) => {
      const selected = idx === activeIndex;
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) item.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function runIndex(idx) {
    const cmd = visibleCommands[idx];
    close();
    if (cmd && typeof cmd.run === 'function') cmd.run();
  }

  function open(initialQuery = '') {
    if (!overlay) return;
    if (document.activeElement && document.activeElement !== document.body) {
      prevFocus = document.activeElement;
    }
    overlay.hidden = false;
    activeIndex = 0;
    if (input) input.value = initialQuery;
    render();
    requestAnimationFrame(() => input?.focus());
  }

  function close() {
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    if (input) input.value = '';
    if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') {
      prevFocus.focus();
    }
    prevFocus = null;
  }

  function toggle() {
    if (overlay?.hidden) open('');
    else close();
  }

  function isOpen() {
    return Boolean(overlay && !overlay.hidden);
  }

  overlay?.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  input?.addEventListener('input', () => {
    activeIndex = 0;
    render();
  });

  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!visibleCommands.length) return;
      activeIndex = (activeIndex + 1) % visibleCommands.length;
      syncActive();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!visibleCommands.length) return;
      activeIndex = (activeIndex - 1 + visibleCommands.length) % visibleCommands.length;
      syncActive();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (visibleCommands.length) runIndex(activeIndex);
    }
  });

  return { open, close, toggle, isOpen };
}
