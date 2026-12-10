/**
 * Tauri v2 desktop bridge for ClickVideo Studio & Storage.
 *
 * Bridges Studio's PlatformAdapter contract and StorageBackend interface to the
 * Rust Tauri commands managing local workspace folders, native dialogs, tray
 * state, and global shortcuts.
 */

import {
  bytesToBase64,
  bytesToDataUrl,
  dataUrlToBytes,
  parseImportedBundle,
} from '../../../packages/core/storage.js';
import { stepFrameAssets, setStepFrameId } from '../../../packages/core/frame-assets.js';

function resolveDefaultInvoke() {
  return globalThis.window?.__TAURI__?.core?.invoke;
}

function resolveDefaultListen() {
  return globalThis.window?.__TAURI__?.event?.listen;
}

function mimeFromDataUrl(dataUrl, fallback = 'image/webp') {
  const match = /^data:(image\/[a-z0-9+.-]+);/i.exec(String(dataUrl || ''));
  return match ? match[1].toLowerCase() : fallback;
}

async function payloadToBase64(blobOrText) {
  if (typeof Blob !== 'undefined' && blobOrText instanceof Blob) {
    const buf = new Uint8Array(await blobOrText.arrayBuffer());
    return bytesToBase64(buf);
  }
  if (blobOrText instanceof Uint8Array) return bytesToBase64(blobOrText);
  if (blobOrText instanceof ArrayBuffer) return bytesToBase64(new Uint8Array(blobOrText));
  return bytesToBase64(new TextEncoder().encode(String(blobOrText ?? '')));
}

function registerTauriEvent(listenFn, eventName, handler) {
  if (typeof listenFn !== 'function' || typeof handler !== 'function') return () => {};
  let disposed = false;
  let unlistenFn = null;
  Promise.resolve(listenFn(eventName, (event) => {
    if (!disposed) handler(event?.payload, event);
  }))
    .then((unlisten) => {
      if (disposed) {
        if (typeof unlisten === 'function') unlisten();
      } else {
        unlistenFn = unlisten;
      }
    })
    .catch(() => {});
  return () => {
    disposed = true;
    if (typeof unlistenFn === 'function') {
      try {
        unlistenFn();
      } catch {
        /* ignore cleanup errors */
      }
      unlistenFn = null;
    }
  };
}

/**
 * StorageBackend implementation persisted as human-readable folders on disk
 * (`<workspaceDir>/<slug>_<shortId>/session.json` + `frames/<stepId>.webp`).
 */
export function createTauriStorageBackend({ invoke } = {}) {
  const call = (cmd, args = {}) => {
    const fn = invoke || resolveDefaultInvoke();
    if (typeof fn !== 'function') {
      return Promise.reject(new Error('Tauri invoke API is unavailable.'));
    }
    return fn(cmd, args);
  };

  return {
    kind: 'tauri-workspace',
    async putSession(session) {
      const res = await call('workspace_save_session', { session });
      if (!res?.ok) throw new Error(res?.message || res?.reason || 'workspace_save_session failed');
      return res.session;
    },
    async getSession(id) {
      const res = await call('workspace_get_session', { id });
      return res?.ok ? res.session : null;
    },
    async listSessions() {
      const res = await call('workspace_list_sessions');
      return res?.ok && Array.isArray(res.sessions) ? res.sessions : [];
    },
    async deleteSession(id) {
      const res = await call('workspace_delete_session', { id });
      return Boolean(res?.ok);
    },
    async putFrame(frame) {
      const dataUrl = frame.dataUrl || bytesToDataUrl(frame.bytes, frame.mime || 'image/webp');
      const res = await call('workspace_save_frame', {
        sessionId: frame.sessionId,
        stepId: frame.stepId,
        dataUrl,
        width: frame.width || 0,
        height: frame.height || 0,
        mime: frame.mime || 'image/webp',
        previousFrameId: null,
      });
      if (!res?.ok) throw new Error(res?.message || res?.reason || 'workspace_save_frame failed');
      return res.frameId;
    },
    async getFrame(id) {
      const res = await call('workspace_get_frame', { id });
      if (!res?.ok || !res.frame?.dataUrl) return null;
      const mime = res.frame.mime || mimeFromDataUrl(res.frame.dataUrl);
      const bytes = dataUrlToBytes(res.frame.dataUrl);
      return {
        id: res.frame.id || id,
        sessionId: res.frame.sessionId || '',
        stepId: res.frame.stepId || id,
        mime,
        bytes,
        byteLength: bytes.byteLength,
      };
    },
    async framesForSession(sessionId) {
      const res = await call('workspace_get_session_frames', { id: sessionId });
      if (!res?.ok || !res.frames) return [];
      const detail = await call('workspace_get_session', { id: sessionId });
      const ids = new Map((detail?.session?.steps || []).flatMap((step) => stepFrameAssets(step).map((asset) => [asset.key, asset.frameId || step.id])));
      return Object.entries(res.frames).map(([stepId, dataUrl]) => {
        const mime = mimeFromDataUrl(dataUrl);
        const bytes = dataUrlToBytes(dataUrl);
        return {
          id: ids.get(stepId) || stepId,
          sessionId,
          stepId,
          mime,
          bytes,
          byteLength: bytes.byteLength,
        };
      });
    },
    async deleteFrame(id) {
      const res = await call('workspace_delete_frame', { id });
      return Boolean(res?.ok);
    },
    async deleteFrames(sessionId) {
      const res = await call('workspace_delete_session_frames', { id: sessionId });
      return Boolean(res?.ok);
    },
    async size() {
      const res = await call('workspace_storage_usage');
      return res?.ok ? res.usage : { sessions: 0, frames: 0, bytes: 0 };
    },
    async cleanupOrphans() {
      const res = await call('workspace_cleanup_storage');
      if (!res?.ok) throw new Error(res?.message || 'Storage cleanup failed.');
      return res.cleanup;
    },
    async clear() {
      const res = await call('workspace_clear');
      if (!res?.ok) throw new Error(res?.message || 'workspace_clear failed');
    },
  };
}

/** PlatformAdapter for the Windows Tauri v2 desktop application. */
export function createTauriAdapter({ invoke, listen } = {}) {
  const call = (cmd, args = {}) => {
    const fn = invoke || resolveDefaultInvoke();
    if (typeof fn !== 'function') {
      return Promise.reject(new Error('Tauri invoke API is unavailable.'));
    }
    return fn(cmd, args);
  };
  const subscribe = (eventName, handler) => registerTauriEvent(listen || resolveDefaultListen(), eventName, handler);

  return {
    kind: 'desktop',
    capabilities: {
      canRecordDesktop: true,
      canRecordBrowserTab: false,
      hasNativeFileDialog: true,
      hasCustomTitlebar: false,
      hasLocalWorkspace: true,
    },
    async send(type, extra = {}) {
      try {
        switch (type) {
          case 'PING':
            return await call('desktop_ping');
          case 'GET_SETTINGS':
            return await call('workspace_get_settings');
          case 'SET_SETTINGS':
            return await call('workspace_set_settings', { patch: extra.patch || {} });
          case 'LIST_SESSIONS':
            return await call('workspace_list_sessions');
          case 'STORAGE_USAGE':
            return await call('workspace_storage_usage');
          case 'CLEANUP_STORAGE':
            return await call('workspace_cleanup_storage');
          case 'GET_SESSION':
            return await call('workspace_get_session', { id: extra.id });
          case 'GET_SESSION_FRAMES': {
            const useProtocol = typeof window !== 'undefined' && Boolean(window.__TAURI__) && !invoke;
            if (useProtocol) {
              const protoRes = await call('workspace_get_session_frame_urls', { id: extra.id });
              if (protoRes?.ok && protoRes.frames) return protoRes;
            }
            return await call('workspace_get_session_frames', { id: extra.id });
          }
          case 'GET_FRAME':
            return await call('workspace_get_frame', { id: extra.id });
          case 'GET_PROJECT_FRAMES':
            return await call('workspace_get_session_frames', { id: extra.id });
          case 'LIST_PROJECT_VERSIONS':
            return await call('workspace_list_project_versions', { id: extra.id });
          case 'COMMIT_PROJECT':
            return await call('workspace_commit_project', { guard: extra.guard || null, entries: extra.entries });
          case 'SAVE_SESSION':
            return await call('workspace_save_session', { session: extra.session });
          case 'DELETE_SESSION':
            return await call('workspace_delete_session', { id: extra.id });
          case 'SAVE_FRAME':
            return await call('workspace_save_frame', {
              sessionId: extra.sessionId,
              stepId: extra.stepId,
              dataUrl: extra.dataUrl,
              width: extra.width || 0,
              height: extra.height || 0,
              mime: extra.mime || 'image/webp',
              previousFrameId: extra.previousFrameId || null,
            });
          case 'DELETE_FRAME':
            return await call('workspace_delete_frame', {
              id: extra.id,
              sessionId: extra.sessionId || null,
              stepId: extra.stepId || null,
            });
          case 'IMPORT_BUNDLE': {
            const { session, frames } = parseImportedBundle(extra.bundle || {});
            const created = await call('workspace_save_session', { session });
            if (!created?.ok) return created || { ok: false, reason: 'save_failed' };
            const persistedSession = created.session || session;
            try {
              for (const step of persistedSession.steps || []) {
                for (const asset of stepFrameAssets(step)) {
                const dataUrl = frames[asset.key];
                if (!dataUrl) continue;
                const saved = await call('workspace_save_frame', {
                  sessionId: persistedSession.id,
                  stepId: asset.role === 'before' ? step.id : `${step.id}_${asset.role}_${asset.index ?? 0}`,
                  dataUrl,
                  width: step.viewport?.width || persistedSession.viewport?.width || 1280,
                  height: step.viewport?.height || persistedSession.viewport?.height || 800,
                  mime: mimeFromDataUrl(dataUrl),
                  previousFrameId: null,
                });
                if (!saved?.ok) throw new Error(saved?.message || saved?.reason || 'Could not save project frame');
                setStepFrameId(step, asset, saved.frameId);
                }
              }
              const finalized = await call('workspace_save_session', { session: persistedSession });
              if (!finalized?.ok) throw new Error(finalized?.message || finalized?.reason || 'Could not save project');
              return { ok: true, session: finalized.session, frameCount: Object.keys(frames).length };
            } catch (error) {
              await call('workspace_delete_session', { id: persistedSession.id }).catch(() => {});
              throw error;
            }
          }
          case 'GET_DESKTOP_CONFIG':
            return await call('desktop_get_config');
          case 'CHECK_UPDATE':
            return await call('desktop_check_update');
          case 'INSTALL_UPDATE':
            return await call('desktop_install_update');
          case 'SET_DESKTOP_CONFIG':
            return await call('desktop_set_config', { patch: extra.patch || {} });
          case 'PICK_WORKSPACE_DIR':
            return await call('desktop_pick_workspace_dir');
          case 'OPEN_WORKSPACE_FOLDER':
            return await call('desktop_open_workspace_folder');
          case 'GET_RECORDING_STATUS':
            return await call('desktop_get_recording_status');
          case 'LIST_CAPTURE_TARGETS':
            return await call('desktop_list_capture_targets');
          case 'OPEN_SELECTOR':
            return await call('desktop_open_selector', { mode: extra.mode || 'window' });
          case 'PAUSE_RECORDING':
            return await call('desktop_pause_recording');
          case 'RESUME_RECORDING':
            return await call('desktop_resume_recording');
          case 'CAPTURE_RESULT_STEP':
            return await call('desktop_capture_result_step');
          case 'QUIT_APP':
            return await call('desktop_quit_app');
          case 'START_RECORDING':
            return await call('desktop_start_recording', { options: { ...extra.options, mode: extra.mode || extra.options?.mode || 'window' } });
          case 'STOP_RECORDING':
            return await call('desktop_stop_recording');
          case 'TOGGLE_RECORDING':
            return await call('desktop_toggle_recording');
          case 'EXPORT_MARKDOWN_BUNDLE':
            return await call('desktop_export_markdown_bundle', {
              slug: extra.slug || 'clickvideo-tutorial',
              markdown: extra.markdown || '',
              assets: Array.isArray(extra.assets) ? extra.assets : [],
            });
          default:
            return { ok: false, reason: 'unknown_message', type };
        }
      } catch (error) {
        return { ok: false, reason: 'ipc_error', message: String(error?.message || error) };
      }
    },
    async startNewRecording(options = {}) {
      try {
        return await call('desktop_start_recording', { options: { ...options, mode: options?.mode || 'window' } });
      } catch (error) {
        return { ok: false, status: 'error', message: String(error?.message || error) };
      }
    },
    subscribeRecordingComplete(onComplete) {
      if (typeof onComplete !== 'function') return () => {};
      return subscribe('clickdemo://recording-complete', (payload) => {
        onComplete(payload?.sessionId || null, payload || {});
      });
    },
    subscribeUpdateProgress(handler) {
      return subscribe('clickdemo://update-progress', handler);
    },
    subscribeDesktopEvents({ onWindowHidden, onHotkeyToggle, onWorkspaceChanged, onStepOcrUpdated, onRecordingError } = {}) {
      const unsubs = [
        subscribe('clickdemo://window-hidden', () => onWindowHidden?.()),
        subscribe('clickdemo://hotkey-toggle-recording', (payload) => onHotkeyToggle?.(payload)),
        subscribe('clickdemo://workspace-changed', (payload) => onWorkspaceChanged?.(payload)),
        subscribe('clickdemo://step-ocr-updated', (payload) => onStepOcrUpdated?.(payload)),
        subscribe('clickdemo://recording-error', (payload) => onRecordingError?.(payload)),
      ];
      return () => {
        for (const unsub of unsubs) unsub();
      };
    },
    async saveFile(filename, blobOrText, mime = 'text/plain') {
      try {
        const base64 = await payloadToBase64(blobOrText);
        return await call('desktop_save_file', { filename, base64, mime });
      } catch (error) {
        return { ok: false, message: String(error?.message || error) };
      }
    },
  };
}
