/**
 * Platform adapter abstraction for ClickDemo Studio.
 *
 * Isolates host-specific capabilities (Chrome MV3 extension runtime, standalone
 * browser mode, or Tauri v2 Windows desktop app) so Studio UI code stays free
 * of `chrome.*` and OS-specific globals.
 */

import {
  commitProject,
  listProjectVersions,
  deleteFrame,
  deleteSession,
  listSessions,
  loadFrame,
  loadSession,
  loadSessionFrames,
  parseImportedBundle,
  saveFrame,
  saveSession,
  storageUsage,
} from '../core/storage.js';

const SETTINGS_STORAGE_KEY = 'clickdemo_settings';

const DEFAULT_SETTINGS = {
  autoRedact: true,
  captureFrames: true,
  webpQuality: 0.82,
  defaultScale: 1.55,
  motion: 'smooth',
  embedAutoplay: false,
};

let activeAdapter = null;

/** Default browser `<a download>` exporter used in Chrome extension and web mode. */
export function browserDownloadFile(filename, blobOrText, mime = 'text/plain') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([blobOrText], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { ok: true };
}

/** Adapter backed by the Chrome MV3 extension service worker & storage events. */
export function createChromeExtensionAdapter() {
  const adapter = {
    kind: 'chrome-extension',
    capabilities: {
      canRecordDesktop: false,
      canRecordBrowserTab: true,
      hasNativeFileDialog: false,
      hasCustomTitlebar: false,
      hasLocalWorkspace: false,
    },
    async send(type, extra = {}) {
      try {
        const res = await chrome.runtime.sendMessage({ type, ...extra });
        if (!res) return { ok: false, reason: 'empty_response' };
        return res;
      } catch (error) {
        return { ok: false, reason: 'worker_unreachable', message: String(error?.message || error) };
      }
    },
    async startNewRecording() {
      const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }).catch(() => []);
      const unrecordable = /^(chrome|edge|about|devtools|view-source|chrome-extension):/i;
      const candidates = [];
      for (const win of windows) {
        for (const tab of win.tabs || []) {
          if (tab.url && !unrecordable.test(tab.url)) candidates.push(tab);
        }
      }
      candidates.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      const tab = candidates[0];
      if (!tab) {
        return {
          ok: false,
          status: 'no_tab',
          message: 'Open the site you want to record in another tab, then press Alt+Shift+R or click the ClickDemo toolbar icon.',
        };
      }
      const res = await adapter.send('START_RECORDING', { tabId: tab.id });
      if (tab.windowId) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      if (tab.id) chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      if (!res.ok) {
        // With activeTab-only privacy, Chrome requires a user gesture on the target tab.
        return {
          ok: false,
          status: 'needs_gesture',
          message: 'Switched to your tab — press Alt+Shift+R (or click the toolbar icon) to start recording.',
        };
      }
      return {
        ok: true,
        status: 'started',
        message: 'Recording started. Click through the flow, then press Alt+Shift+R to stop.',
      };
    },
    subscribeRecordingComplete(onComplete) {
      if (typeof chrome === 'undefined' || !chrome.storage?.onChanged || typeof onComplete !== 'function') {
        return () => {};
      }
      const listener = (changes, area) => {
        if (area !== 'session' || !changes.clickdemo_recording_state) return;
        const prev = changes.clickdemo_recording_state.oldValue;
        const next = changes.clickdemo_recording_state.newValue;
        if (prev?.recording && !next?.recording && next?.sessionId) {
          onComplete(next.sessionId);
        }
      };
      chrome.storage.onChanged.addListener(listener);
      return () => chrome.storage.onChanged.removeListener(listener);
    },
    saveFile: browserDownloadFile,
  };
  return adapter;
}

/**
 * Standalone adapter allowing Studio to run without Chrome extension APIs
 * (in a normal web tab using IndexedDB, or in Node.js tests using the memory backend).
 */
export function createStandaloneWebAdapter(options = {}) {
  let memorySettings = { ...DEFAULT_SETTINGS, ...(options.defaultSettings || {}) };

  function hasBrowserLocalStorage() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    try {
      return typeof window.localStorage !== 'undefined';
    } catch {
      return false;
    }
  }

  function readSettings() {
    if (hasBrowserLocalStorage()) {
      try {
        const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      } catch {
        /* ignore malformed localStorage settings */
      }
    }
    return { ...memorySettings };
  }

  function writeSettings(patch = {}) {
    const next = { ...readSettings(), ...patch };
    memorySettings = next;
    if (hasBrowserLocalStorage()) {
      try {
        window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore storage quota errors */
      }
    }
    return next;
  }

  return {
    kind: 'web',
    capabilities: {
      canRecordDesktop: false,
      canRecordBrowserTab: false,
      hasNativeFileDialog: false,
      hasCustomTitlebar: false,
      hasLocalWorkspace: false,
    },
    async send(type, extra = {}) {
      try {
        switch (type) {
          case 'PING':
            return { ok: true, standalone: true };
          case 'GET_SETTINGS':
            return { ok: true, settings: readSettings() };
          case 'SET_SETTINGS':
            return { ok: true, settings: writeSettings(extra.patch || {}) };
          case 'LIST_SESSIONS': {
            const sessions = await listSessions();
            return {
              ok: true,
              sessions: sessions.map((s) => ({
                id: s.id,
                title: s.title,
                projectId: s.projectId,
                updatedAt: s.updatedAt,
                createdAt: s.createdAt,
                stepCount: s.steps.length,
                viewport: s.viewport,
                siteUrl: s.siteUrl,
                regionCount: s.steps.reduce((sum, step) => sum + (step.regions?.length || 0), 0),
              })),
            };
          }
          case 'STORAGE_USAGE':
            return { ok: true, usage: await storageUsage() };
          case 'GET_SESSION': {
            const session = await loadSession(extra.id);
            if (!session) return { ok: false, reason: 'not_found' };
            return { ok: true, session };
          }
          case 'GET_SESSION_FRAMES': {
            const frames = await loadSessionFrames(extra.id);
            return {
              ok: true,
              frames: Object.fromEntries([...frames].map(([stepId, frame]) => [stepId, frame.dataUrl])),
            };
          }
          case 'GET_FRAME': {
            const frame = await loadFrame(extra.id);
            return frame ? { ok: true, frame } : { ok: false, reason: 'not_found' };
          }
          case 'LIST_PROJECT_VERSIONS':
            return { ok: true, versions: await listProjectVersions(extra.id) };
          case 'COMMIT_PROJECT':
            return { ok: true, session: await commitProject(extra) };
          case 'SAVE_SESSION': {
            const saved = await saveSession(extra.session);
            return { ok: true, session: saved };
          }
          case 'DELETE_SESSION':
            await deleteSession(extra.id);
            return { ok: true };
          case 'SAVE_FRAME': {
            const { sessionId, stepId, dataUrl, width, height, mime, previousFrameId } = extra;
            if (!sessionId || !stepId || !dataUrl) return { ok: false, reason: 'invalid_frame' };
            if (previousFrameId) await deleteFrame(previousFrameId).catch(() => {});
            const frameId = await saveFrame({
              sessionId,
              stepId,
              dataUrl,
              width,
              height,
              mime: mime || 'image/webp',
            });
            return { ok: true, frameId };
          }
          case 'DELETE_FRAME':
            if (!extra.id) return { ok: false, reason: 'missing_id' };
            await deleteFrame(extra.id);
            return { ok: true };
          case 'IMPORT_BUNDLE': {
            const { session, frames } = parseImportedBundle(extra.bundle || {});
            for (const step of session.steps) {
              const dataUrl = frames[step.id];
              if (!dataUrl) continue;
              const mimeMatch = /^data:(image\/[a-z+]+);/i.exec(dataUrl);
              const frameId = await saveFrame({
                sessionId: session.id,
                stepId: step.id,
                dataUrl,
                width: step.viewport?.width || session.viewport?.width || 1280,
                height: step.viewport?.height || session.viewport?.height || 800,
                mime: mimeMatch ? mimeMatch[1] : 'image/webp',
              });
              step.frameId = frameId;
            }
            const saved = await saveSession(session);
            return { ok: true, session: saved, frameCount: Object.keys(frames).length };
          }
          case 'EXPORT_MARKDOWN_BUNDLE': {
            const filename = `${extra.slug || 'clickvideo-tutorial'}.md`;
            const saved = await (options.saveFile || browserDownloadFile)(
              filename,
              String(extra.markdown || ''),
              'text/markdown;charset=utf-8',
            );
            return { ok: Boolean(saved?.ok !== false), markdownOnly: true, filename };
          }
          case 'START_RECORDING':
          case 'STOP_RECORDING':
          case 'TOGGLE_RECORDING':
            return { ok: false, reason: 'unsupported_in_web' };
          default:
            return { ok: false, reason: 'unknown_message', type };
        }
      } catch (error) {
        return { ok: false, reason: 'handler_error', message: String(error?.message || error) };
      }
    },
    async startNewRecording() {
      return {
        ok: false,
        status: 'unsupported',
        message: 'Standalone mode: import a .clickdemo.json bundle or use the desktop/extension app to record.',
      };
    },
    subscribeRecordingComplete() {
      return () => {};
    },
    saveFile: options.saveFile || browserDownloadFile,
  };
}

/** Installs an explicit platform adapter (or resets auto-detection with null). */
export function setPlatformAdapter(adapter) {
  activeAdapter = adapter || null;
  return activeAdapter;
}

/** Returns the active platform adapter, auto-detecting Chrome MV3 vs standalone web. */
export function getPlatformAdapter() {
  if (activeAdapter) return activeAdapter;
  if (globalThis.__CLICKDEMO_ADAPTER__) return globalThis.__CLICKDEMO_ADAPTER__;
  if (typeof chrome !== 'undefined' && chrome.runtime?.id && typeof chrome.runtime?.sendMessage === 'function') {
    activeAdapter = createChromeExtensionAdapter();
    return activeAdapter;
  }
  activeAdapter = createStandaloneWebAdapter();
  return activeAdapter;
}
