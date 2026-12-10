/**
 * Local persistence.
 *
 * Everything lives in IndexedDB inside the extension origin: sessions (metadata +
 * steps + redaction regions) in one store and the captured screenshot frames in
 * another. Frames are stored as `ArrayBuffer` blobs keyed by a generated id so a
 * session row stays small and a frame can be garbage-collected independently.
 *
 * The module is deliberately isomorphic:
 *   - Browser / extension: real IndexedDB,
 *   - Node.js tests: an in-memory adapter with the same async API.
 */

import { createId, createSession, MAX_STEPS, SESSION_SCHEMA_VERSION } from './model.js';
import { matchesProjectBase } from './project-versions.js';
import { referencedFrameIds, remapSceneReferences, setStepFrameId, stepFrameAssets } from './frame-assets.js';

export const DB_NAME = 'clickdemo_db';
export const DB_VERSION = 2;
export const STORE_SESSIONS = 'sessions';
export const STORE_FRAMES = 'frames';

let memoryBackend = null;
let idbBackend = null;
let customBackend = null;

const REQUIRED_BACKEND_METHODS = [
  'putSession',
  'getSession',
  'listSessions',
  'deleteSession',
  'putFrame',
  'getFrame',
  'framesForSession',
  'deleteFrame',
  'deleteFrames',
  'size',
  'clear',
];

/**
 * Installs a custom storage backend (e.g. Tauri LocalFS workspace) or resets
 * back to the default IndexedDB/memory auto-selection when passed null/undefined.
 */
export function setCustomBackend(backend) {
  if (backend == null) {
    customBackend = null;
    return null;
  }
  if (typeof backend !== 'object') {
    throw new TypeError('Custom storage backend must be an object.');
  }
  for (const method of REQUIRED_BACKEND_METHODS) {
    if (typeof backend[method] !== 'function') {
      throw new TypeError(`Custom storage backend missing required method "${method}".`);
    }
  }
  customBackend = backend;
  return customBackend;
}

export function getCustomBackend() {
  return customBackend;
}

/** Deterministic in-memory backend used by the unit tests. */
export function createMemoryBackend() {
  const sessions = new Map();
  const frames = new Map();
  return {
    kind: 'memory',
    async putSession(session) {
      sessions.set(session.id, JSON.parse(JSON.stringify(session)));
      return session;
    },
    async getSession(id) {
      return sessions.get(id) ?? null;
    },
    async listSessions() {
      return [...sessions.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },
    async commitProject(guard, entries) {
      validateProjectCommit(guard, guard && sessions.get(guard.id), entries, [...sessions.values()]);
      for (const { session, frames: records, replaceFrames } of entries) {
        if (replaceFrames) {
          for (const [key, frame] of frames) if (frame.sessionId === session.id) frames.delete(key);
        }
        for (const record of records) frames.set(record.id, record);
        sessions.set(session.id, structuredClone(session));
      }
    },
    async deleteSession(id) {
      const ids = new Set([id, ...[...sessions.values()].filter((row) => row.historyOf === id).map((row) => row.id)]);
      for (const sessionId of ids) sessions.delete(sessionId);
      for (const [key, frame] of frames) if (ids.has(frame.sessionId)) frames.delete(key);
      return true;
    },
    async putFrame(frame) {
      frames.set(frame.id, frame);
      return frame.id;
    },
    async getFrame(id) {
      return frames.get(id) ?? null;
    },
    async framesForSession(sessionId) {
      return [...frames.values()].filter((f) => f.sessionId === sessionId);
    },
    async deleteFrame(id) {
      frames.delete(id);
      return true;
    },
    async deleteFrames(sessionId) {
      for (const [key, frame] of frames) if (frame.sessionId === sessionId) frames.delete(key);
      return true;
    },
    async size() {
      let bytes = 0;
      for (const frame of frames.values()) bytes += frame.byteLength || frame.bytes?.byteLength || 0;
      return { sessions: sessions.size, frames: frames.size, bytes };
    },
    async cleanupOrphans() {
      const used = new Set([...sessions.values()].flatMap(referencedFrameIds));
      let removed = 0, bytes = 0;
      for (const [id, frame] of frames) {
        if (used.has(id)) continue;
        frames.delete(id);
        removed++;
        bytes += frame.byteLength || frame.bytes?.byteLength || 0;
      }
      return { removed, bytes };
    },
    async clear() {
      sessions.clear();
      frames.clear();
    },
  };
}

/** Forces the next getBackend() call to build a fresh memory backend. */
export function resetMemoryBackend() {
  memoryBackend = null;
}

export function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && typeof IDBKeyRange !== 'undefined';
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const store = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains(STORE_FRAMES)) {
        const store = db.createObjectStore(STORE_FRAMES, { keyPath: 'id' });
        store.createIndex('sessionId', 'sessionId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbRequest(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function validateProjectCommit(guard, current, entries, rows) {
  if (guard && (!matchesProjectBase(current, guard.base) || current.historyOf)) {
    throw new Error('The local project changed. Reopen it and try again.');
  }
  for (const { session } of entries) {
    if (session.id !== guard?.id && rows.some((row) => row?.id === session.id)) {
      throw new Error('A local project already uses this ID.');
    }
    if (session.id !== guard?.id && !session.historyOf && rows.some((row) =>
      row && !row.historyOf && row.projectId === session.projectId)) {
      throw new Error('This project already exists. Reopen the import preview.');
    }
    if (session.historyOf && (session.historyOf !== guard?.id || rows.some((row) =>
      row?.historyOf === session.historyOf && row.revisionId === session.revisionId))) {
      throw new Error('This version has already been saved.');
    }
  }
}

function transactionDone(tx) {
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('Storage transaction cancelled.'));
  });
  done.catch(() => {});
  return done;
}

function createIndexedDbBackend() {
  let dbPromise = null;
  const db = () => {
    if (!dbPromise) {
      dbPromise = openDb().then((database) => {
        database.onversionchange = () => {
          database.close();
          dbPromise = null;
        };
        database.onclose = () => {
          dbPromise = null;
        };
        return database;
      }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  };

  return {
    kind: 'indexeddb',
    async putSession(session) {
      const database = await db();
      const tx = database.transaction(STORE_SESSIONS, 'readwrite');
      tx.objectStore(STORE_SESSIONS).put(session);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      return session;
    },
    async getSession(id) {
      const database = await db();
      const tx = database.transaction(STORE_SESSIONS, 'readonly');
      return (await idbRequest(tx.objectStore(STORE_SESSIONS).get(id))) ?? null;
    },
    async listSessions() {
      const database = await db();
      const tx = database.transaction(STORE_SESSIONS, 'readonly');
      const rows = (await idbRequest(tx.objectStore(STORE_SESSIONS).getAll())) ?? [];
      return rows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    },
    async commitProject(guard, entries) {
      const database = await db();
      const tx = database.transaction([STORE_SESSIONS, STORE_FRAMES], 'readwrite');
      const done = transactionDone(tx);
      const sessions = tx.objectStore(STORE_SESSIONS);
      const frames = tx.objectStore(STORE_FRAMES);
      try {
        const [current, rows] = await Promise.all([
          guard ? idbRequest(sessions.get(guard.id)) : null,
          entries.some(({ session }) => session.id !== guard?.id) ? idbRequest(sessions.getAll()) : [],
        ]);
        validateProjectCommit(guard, current, entries, rows);
        for (const { session, frames: records, replaceFrames } of entries) {
          if (replaceFrames) {
            const old = await idbRequest(frames.index('sessionId').getAllKeys(session.id));
            for (const key of old) frames.delete(key);
          }
          for (const record of records) frames.add(record);
          sessions.put(session);
        }
      } catch (error) {
        try { tx.abort(); } catch { /* The browser already aborted the transaction. */ }
        await done.catch(() => {});
        throw error;
      }
      await done;
    },
    async deleteSession(id) {
      const database = await db();
      const tx = database.transaction([STORE_SESSIONS, STORE_FRAMES], 'readwrite');
      const done = transactionDone(tx);
      const sessions = tx.objectStore(STORE_SESSIONS);
      const frames = tx.objectStore(STORE_FRAMES);
      const rows = await idbRequest(sessions.getAll());
      for (const sessionId of [id, ...rows.filter((row) => row.historyOf === id).map((row) => row.id)]) {
        const keys = await idbRequest(frames.index('sessionId').getAllKeys(sessionId));
        for (const key of keys) frames.delete(key);
        sessions.delete(sessionId);
      }
      await done;
      return true;
    },
    async putFrame(frame) {
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readwrite');
      tx.objectStore(STORE_FRAMES).put(frame);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return frame.id;
    },
    async getFrame(id) {
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readonly');
      return (await idbRequest(tx.objectStore(STORE_FRAMES).get(id))) ?? null;
    },
    async framesForSession(sessionId) {
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readonly');
      const index = tx.objectStore(STORE_FRAMES).index('sessionId');
      return (await idbRequest(index.getAll(sessionId))) ?? [];
    },
    async deleteFrame(id) {
      if (!id) return false;
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readwrite');
      tx.objectStore(STORE_FRAMES).delete(id);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return true;
    },
    async deleteFrames(sessionId) {
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readwrite');
      const index = tx.objectStore(STORE_FRAMES).index('sessionId');
      const rows = (await idbRequest(index.getAllKeys(sessionId))) ?? [];
      for (const key of rows) tx.objectStore(STORE_FRAMES).delete(key);
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      return true;
    },
    async size() {
      const sessions = await this.listSessions();
      const database = await db();
      const tx = database.transaction(STORE_FRAMES, 'readonly');
      const frames = (await idbRequest(tx.objectStore(STORE_FRAMES).getAll())) ?? [];
      const bytes = frames.reduce((sum, f) => sum + (f.bytes?.byteLength || 0), 0);
      return { sessions: sessions.length, frames: frames.length, bytes };
    },
    async cleanupOrphans() {
      const database = await db();
      const tx = database.transaction([STORE_SESSIONS, STORE_FRAMES], 'readwrite');
      const done = transactionDone(tx);
      const rows = await idbRequest(tx.objectStore(STORE_SESSIONS).getAll());
      const used = new Set(rows.flatMap(referencedFrameIds));
      let removed = 0, bytes = 0;
      await new Promise((resolve, reject) => {
        const request = tx.objectStore(STORE_FRAMES).openCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) { resolve(); return; }
          if (!used.has(cursor.key)) {
            removed++;
            bytes += cursor.value.byteLength || cursor.value.bytes?.byteLength || 0;
            cursor.delete();
          }
          cursor.continue();
        };
      });
      await done;
      return { removed, bytes };
    },
    async clear() {
      const database = await db();
      const tx = database.transaction([STORE_SESSIONS, STORE_FRAMES], 'readwrite');
      tx.objectStore(STORE_SESSIONS).clear();
      tx.objectStore(STORE_FRAMES).clear();
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    },
  };
}

/** Returns the active backend, preferring any registered custom backend. */
export function getBackend() {
  if (customBackend) return customBackend;
  if (hasIndexedDb()) {
    if (!idbBackend) idbBackend = createIndexedDbBackend();
    return idbBackend;
  }
  if (!memoryBackend) memoryBackend = createMemoryBackend();
  return memoryBackend;
}

export async function saveSession(session) {
  const normalized = createSession(session);
  normalized.updatedAt = Date.now();
  return getBackend().putSession(normalized);
}

export function isVersionedBundle(raw, session) {
  return raw?.format === 'clickdemo-bundle' && raw.version === 1 && raw.projectHistory === 1
    && raw.session?.projectId === session.projectId && Boolean(session.revisionId);
}

export async function loadSession(id) {
  return getBackend().getSession(id);
}

export async function listSessions() {
  return (await getBackend().listSessions()).filter((row) => !row.historyOf);
}

export async function listProjectVersions(id) {
  const rows = await getBackend().listSessions();
  return rows.filter((row) => row.historyOf === id).map((row) => ({
    id: row.id, title: row.title, revisionId: row.revisionId, updatedAt: row.updatedAt, stepCount: row.steps.length,
  }));
}

export async function commitProject({ guard, entries }) {
  const prepared = entries.map(({ session: raw, frames = {}, replaceFrames }) => {
    const session = createSession(raw);
    const records = [];
    for (const step of session.steps) {
      for (const asset of stepFrameAssets(step)) {
        if (!Object.hasOwn(frames, asset.key)) continue;
        const dataUrl = frames[asset.key];
        const mime = /^data:(image\/(?:webp|png|jpeg));base64,/i.exec(dataUrl)?.[1];
        if (!mime) throw new Error('Invalid project image.');
        const frame = makeFrame({
          sessionId: session.id, stepId: step.id, dataUrl, width: step.viewport.width, height: step.viewport.height, mime,
        });
        frame.role = asset.role;
        setStepFrameId(step, asset, frame.id);
        records.push(frame);
      }
    }
    return { session: createSession(session), frames: records, replaceFrames };
  });
  await getBackend().commitProject(guard, prepared);
  return prepared.at(-1).session;
}

export async function deleteSession(id) {
  return getBackend().deleteSession(id);
}

export async function saveFrame({ sessionId, stepId, dataUrl, width, height, mime = 'image/webp' }) {
  const frame = makeFrame({ sessionId, stepId, dataUrl, width, height, mime });
  await getBackend().putFrame(frame);
  return frame.id;
}

function makeFrame({ sessionId, stepId, dataUrl, width, height, mime }) {
  const bytes = dataUrlToBytes(dataUrl);
  return {
    id: createId('frame'),
    sessionId,
    stepId,
    mime,
    width: Math.round(width || 0),
    height: Math.round(height || 0),
    bytes,
    byteLength: bytes.byteLength,
    createdAt: Date.now(),
  };
}

export async function loadFrame(frameId) {
  const frame = await getBackend().getFrame(frameId);
  if (!frame) return null;
  return { ...frame, dataUrl: bytesToDataUrl(frame.bytes, frame.mime) };
}

export async function loadSessionFrames(sessionId) {
  const [session, frames] = await Promise.all([loadSession(sessionId), getBackend().framesForSession(sessionId)]);
  const map = new Map();
  const byId = new Map(frames.map((frame) => [frame.id, frame]));
  const legacy = new Map([...frames].filter((frame) => !frame.role || frame.role === 'before')
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)).map((frame) => [frame.stepId, frame]));
  for (const step of session?.steps || []) {
    for (const asset of stepFrameAssets(step)) {
      const frame = asset.frameId ? byId.get(asset.frameId) : asset.role === 'before' && step.captureStatus !== 'missing' ? legacy.get(step.id) : null;
      if (frame) map.set(asset.key, { ...frame, dataUrl: bytesToDataUrl(frame.bytes, frame.mime) });
    }
  }
  return map;
}

export async function deleteFrame(frameId) {
  if (!frameId) return false;
  return getBackend().deleteFrame(frameId);
}

export async function deleteSessionFrames(sessionId) {
  return getBackend().deleteFrames(sessionId);
}

export async function storageUsage() {
  const backend = getBackend();
  const stats = await backend.size();
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      stats.quota = estimate.quota || 0;
      stats.usage = estimate.usage || 0;
    } catch {
      /* estimate is best-effort */
    }
  }
  return stats;
}

export async function cleanupUnusedFrames() {
  const backend = getBackend();
  if (!backend.cleanupOrphans) throw new Error('Storage cleanup is unavailable on this platform.');
  return backend.cleanupOrphans();
}

/* ----------------------------- helpers ----------------------------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Pure-JS base64 decode (works for both `data:` URLs and bare payloads). */
export function dataUrlToBytes(dataUrl) {
  if (dataUrl instanceof ArrayBuffer) return new Uint8Array(dataUrl);
  if (dataUrl instanceof Uint8Array) return dataUrl;
  const text = String(dataUrl || '');
  const base64 = text.includes(',') ? text.slice(text.indexOf(',') + 1) : text;

  if (typeof atob === 'function') {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const length = Math.floor((clean.length * 3) / 4) - padding;
  const out = new Uint8Array(length);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of clean) {
    const value = B64.indexOf(char);
    if (value === -1) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return out;
}

/** Pure-JS base64 encode for the Node.js side (browser uses the native btoa path). */
export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < view.length; i += chunk) {
      binary += String.fromCharCode(...view.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  let out = '';
  let i = 0;
  for (; i + 2 < view.length; i += 3) {
    const n = (view[i] << 16) | (view[i + 1] << 8) | view[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = view.length - i;
  if (rest === 1) {
    const n = view[i] << 16;
    out += `${B64[(n >> 18) & 63]}${B64[(n >> 12) & 63]}==`;
  } else if (rest === 2) {
    const n = (view[i] << 16) | (view[i + 1] << 8);
    out += `${B64[(n >> 18) & 63]}${B64[(n >> 12) & 63]}${B64[(n >> 6) & 63]}=`;
  }
  return out;
}

export function bytesToDataUrl(bytes, mime = 'image/webp') {
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

/** Guards against importing a session document with more steps than we support. */
export function sanitizeImportedSession(raw) {
  const source = raw?.session && typeof raw.session === 'object' ? raw.session : raw;
  if (Number(source?.schemaVersion || source?.schema) > SESSION_SCHEMA_VERSION) throw new Error('Unsupported project schema version');
  const session = createSession(source);
  session.steps = session.steps.slice(0, MAX_STEPS);
  return session;
}

/**
 * Parses either a plain session JSON or a full project bundle `{ session, frames }`,
 * giving imported sessions fresh IDs so they never collide with existing demos.
 */
export function parseImportedBundle(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid project document');
  }
  if (raw.format === 'clickdemo-bundle' && raw.version !== 1) {
    throw new Error('Unsupported project bundle version');
  }
  if (!Array.isArray((raw.session || raw).steps) && !Array.isArray((raw.session || raw).tracks?.visual)) throw new Error('Missing project steps');
  const base = sanitizeImportedSession(raw);
  const versioned = isVersionedBundle(raw, base);
  if (raw.format === 'clickdemo-bundle' && raw.projectHistory !== undefined
    && (!versioned || raw.session.steps.length > MAX_STEPS)) {
    throw new Error('Invalid project version metadata.');
  }
  const rawFrames = raw?.frames && typeof raw.frames === 'object' ? raw.frames : {};
  const freshSessionId = createId('session');
  const frames = {};
  const sceneIds = new Map(base.tracks.visual.map((scene) => [scene.id, createId(scene.type === 'capture-step' ? 'step' : 'scn')]));
  const steps = base.steps.map((step, index) => {
    const freshStepId = sceneIds.get(step.id) || createId('step');
    const url = [step.id, `f${index}`, String(index)]
      .map((key) => Object.hasOwn(rawFrames, key) ? rawFrames[key] : null).find(Boolean);
    const validUrl = typeof url === 'string' && /^data:image\/(webp|png|jpeg);base64,/i.test(url) ? url : null;
    if ((url || (versioned && step.frameId)) && !validUrl) throw new Error(`Invalid image for step ${index + 1}`);
    if (validUrl) frames[freshStepId] = validUrl;
    const input = step.input ? structuredClone(step.input) : null;
    for (const asset of stepFrameAssets(step).slice(1)) {
      const value = rawFrames[asset.key] || (asset.role === 'after' ? rawFrames[`${step.id}_after`] : null) || asset.src;
      if (value && !/^data:image\/(webp|png|jpeg);base64,/i.test(value)) throw new Error(`Invalid ${asset.role} image for step ${index + 1}`);
      if (!value && versioned && asset.frameId) throw new Error(`Missing ${asset.role} image for step ${index + 1}`);
      if (value) frames[asset.key.replace(step.id, freshStepId)] = value;
      if (asset.role === 'micro') { input.microFrames[asset.index].frameId = null; input.microFrames[asset.index].src = null; }
    }
    return {
      ...step,
      id: freshStepId,
      frameId: null,
      afterFrameId: null,
      frame: { before: null, after: null },
      input,
      ocrStatus: !validUrl ? 'skipped' : step.ocrStatus === 'pending' ? 'failed' : step.ocrStatus,
    };
  });
  const session = createSession({
    ...base,
    id: freshSessionId,
    steps,
    tracks: remapSceneReferences(base.tracks, sceneIds),
    script: remapSceneReferences(base.script, sceneIds),
    projectId: versioned ? base.projectId : freshSessionId,
    revisionId: versioned ? base.revisionId : null,
    ancestors: versioned ? base.ancestors : [],
    historyOf: null,
  });
  return { session, frames };
}
