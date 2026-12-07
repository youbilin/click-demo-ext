/**
 * MV3 service worker — the coordinator.
 *
 * Responsibilities
 *  1. Own the recording state machine. Every mutation goes to
 *     `chrome.storage.session` because the worker is killed after ~30 s idle
 *     (ROADMAP §4.1) — no module-level state is trusted.
 *  2. Inject `src/content/recorder.js` into the active tab on demand (activeTab,
 *     no broad host permissions).
 *  3. Capture a frame with `chrome.tabs.captureVisibleTab` for each step, redact
 *     it destructively, compress to WebP and persist it in IndexedDB.
 *  4. Expose small message handlers for the popup and the Studio.
 *
 * The service worker cannot touch DOM APIs, so all image work goes through
 * OffscreenCanvas (see core/frame-tools.js). If OffscreenCanvas is missing the
 * worker degrades gracefully: steps are still recorded, frames are skipped and
 * the Studio reports "no frame captured".
 */

import { addStep, createSession, guessTitle, MAX_STEPS, reconcileStepToFrame } from '../core/model.js';
import { saveSession, loadSession, listSessions, deleteSession, saveFrame, loadFrame, loadSessionFrames, storageUsage } from '../core/storage.js';
import { processCapturedFrame } from '../core/frame-tools.js';
import { redactText, detectPiiTypes } from '../core/pii-redactor.js';

const STATE_KEY = 'clickdemo_recording_state';
const SETTINGS_KEY = 'clickdemo_settings';
const ACTIVE_SESSION_KEY = 'clickdemo_active_session_id';

const DEFAULT_SETTINGS = {
  autoRedact: true,
  captureFrames: true,
  webpQuality: 0.82,
  defaultScale: 1.55,
  motion: 'smooth',
  embedAutoplay: false,
};

/* --------------------------------- state --------------------------------- */

async function getState() {
  const stored = await chrome.storage.session.get(STATE_KEY);
  return stored[STATE_KEY] ?? { recording: false, sessionId: null, stepCount: 0, tabId: null, startedAt: 0 };
}

async function setState(patch) {
  const next = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ [STATE_KEY]: next });
  await updateBadge(next);
  return next;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

async function updateBadge(state) {
  try {
    if (state.recording) {
      await chrome.action.setBadgeText({ text: String(Math.min(99, state.stepCount || 0)) });
      await chrome.action.setBadgeBackgroundColor({ color: '#f43f5e' });
      await chrome.action.setTitle({ title: `ClickDemo — recording (${state.stepCount || 0} steps)` });
    } else {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'ClickDemo Studio' });
    }
  } catch {
    /* badge is cosmetic; never let it break the state machine */
  }
}

/* ------------------------------- recording ------------------------------- */

async function startRecording(tabId) {
  const settings = await getSettings();
  const tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;

  const session = createSession({
    title: guessTitle({ pageTitle: tab?.title, siteUrl: tab?.url }),
    siteUrl: tab?.url || '',
    viewport: { width: tab?.width || 1280, height: tab?.height || 800 },
  });
  await saveSession(session);
  await setState({ recording: true, sessionId: session.id, stepCount: 0, tabId: tabId ?? null, startedAt: Date.now(), settings });
  await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: session.id });

  if (tabId) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/recorder.js'] });
    } catch (error) {
      return { ok: false, reason: 'inject_failed', message: String(error?.message || error) };
    }
  }
  return { ok: true, sessionId: session.id };
}

async function stopRecording() {
  const state = await getState();
  const settings = await getSettings();
  await setState({ recording: false, tabId: null });

  if (state.tabId) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: state.tabId },
        func: () => window.__clickDemoRecorder?.stop?.(),
      });
    } catch {
      /* tab may already be gone */
    }
  }

  const session = state.sessionId ? await loadSession(state.sessionId) : null;
  if (session) {
    session.updatedAt = Date.now();
    if (!session.steps.length) session.title = guessTitle({ pageTitle: session.title });
    await saveSession(session);
  }
  return { ok: true, sessionId: state.sessionId, stepCount: session?.steps?.length || 0, settings };
}

/**
 * Captures the visible tab and stores a redacted, WebP-compressed frame.
 * Returns the frame id, or null when capture is impossible (restricted page,
 * unsupported canvas) — recording must never hard-fail because of it.
 */
async function captureFrameFor(tabId, windowId, stepInput, settings) {
  if (!settings.captureFrames) return null;
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 92 });
    const regions = settings.autoRedact ? stepInput.regions || [] : [];
    const processed = await processCapturedFrame(dataUrl, regions, {
      quality: settings.webpQuality,
      redaction: { blockSize: 9 },
    });
    return {
      dataUrl: processed.dataUrl,
      width: processed.width,
      height: processed.height,
      report: processed.report,
    };
  } catch (error) {
    console.warn('[ClickDemo] frame capture failed:', error?.message || error);
    return null;
  }
}

async function recordStep(payload, sender) {
  const state = await getState();
  if (!state.recording || !state.sessionId) return { ok: false, reason: 'not_recording' };

  const session = await loadSession(state.sessionId);
  if (!session) return { ok: false, reason: 'session_missing' };

  if (session.steps.length >= MAX_STEPS) {
    return { ok: false, reason: 'step_limit_reached', stepCount: session.steps.length };
  }

  const settings = await getSettings();
  const tabId = sender?.tab?.id ?? state.tabId;
  const windowId = sender?.tab?.windowId;

  // The page may have navigated right before the click: keep the session title
  // and URL fresh so the export header is not stale.
  if (payload?.pageTitle && !session.steps.length) {
    session.title = redactText(String(payload.pageTitle).slice(0, 100)) || session.title;
  }
  if (payload?.pageUrl) session.siteUrl = String(payload.pageUrl).slice(0, 500);

  const frame = await captureFrameFor(tabId, windowId, payload, settings);

  const label = redactText(payload?.label || '');
  const note = redactText(payload?.note || '');
  const piiTypes = detectPiiTypes(`${payload?.label || ''} ${payload?.textSnippet || ''}`);

  const { session: next, added } = addStep(session, {
    ...payload,
    label,
    note,
    viewport: payload?.viewport || { width: session.viewport?.width || 1280, height: session.viewport?.height || 800 },
    // Frame dimensions are the true screenshot size (physical pixels after the
    // browser's DPR scaling), which the player uses for its aspect ratio.
    scale: payload?.scale ?? settings.defaultScale,
    regions: settings.autoRedact ? payload?.regions || [] : [],
  });
  if (!added) return { ok: false, reason: 'step_limit_reached' };

  const step = next.steps[next.steps.length - 1];
  if (frame) {
    const frameId = await saveFrame({
      sessionId: next.id,
      stepId: step.id,
      dataUrl: frame.dataUrl,
      width: frame.width,
      height: frame.height,
    });
    step.frameId = frameId;
    if (frame.width && frame.height) {
      // `window.innerHeight` and the captured frame can disagree by a scrollbar
      // or browser-chrome rounding. The frame is ground truth, so re-derive the
      // normalized click point and blur regions from it (see model.js).
      const reconciled = reconcileStepToFrame(step, { width: frame.width, height: frame.height });
      Object.assign(step, reconciled);
      next.viewport = { width: step.viewport.width, height: step.viewport.height };
    }
  }
  step.piiTypes = [...new Set([...(step.piiTypes || []), ...piiTypes])];

  await saveSession(next);
  await setState({ stepCount: next.steps.length });
  return { ok: true, stepCount: next.steps.length, frameId: step.frameId || null, piiTypes: step.piiTypes };
}

/* -------------------------------- messages -------------------------------- */

const HANDLERS = {
  async PING() {
    return { ok: true, pong: true };
  },

  async GET_STATUS() {
    const state = await getState();
    const settings = await getSettings();
    return { ok: true, ...state, settings };
  },

  async START_RECORDING(message) {
    const state = await getState();
    if (state.recording) return { ok: true, alreadyRecording: true, sessionId: state.sessionId };
    return await startRecording(message.tabId);
  },

  async STOP_RECORDING() {
    return await stopRecording();
  },

  async TOGGLE_RECORDING(message) {
    const state = await getState();
    if (state.recording) return await stopRecording();
    return await startRecording(message.tabId);
  },

  async RECORD_STEP(message, sender) {
    return await recordStep(message.payload, sender);
  },

  async GET_SETTINGS() {
    return { ok: true, settings: await getSettings() };
  },

  async SET_SETTINGS(message) {
    return { ok: true, settings: await setSettings(message.patch || {}) };
  },

  async LIST_SESSIONS() {
    const sessions = await listSessions();
    return {
      ok: true,
      sessions: sessions.map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        createdAt: s.createdAt,
        stepCount: s.steps.length,
        viewport: s.viewport,
        siteUrl: s.siteUrl,
        regionCount: s.steps.reduce((sum, step) => sum + (step.regions?.length || 0), 0),
      })),
    };
  },

  async GET_SESSION(message) {
    const session = await loadSession(message.id);
    if (!session) return { ok: false, reason: 'not_found' };
    return { ok: true, session };
  },

  async GET_SESSION_FRAMES(message) {
    const frames = await loadSessionFrames(message.id);
    return { ok: true, frames: Object.fromEntries([...frames].map(([stepId, frame]) => [stepId, frame.dataUrl])) };
  },

  async GET_FRAME(message) {
    const frame = await loadFrame(message.id);
    return frame ? { ok: true, frame } : { ok: false, reason: 'not_found' };
  },

  async DELETE_SESSION(message) {
    await deleteSession(message.id);
    const state = await getState();
    if (state.sessionId === message.id) {
      await setState({ sessionId: null, stepCount: 0, recording: false });
    }
    return { ok: true };
  },

  async SAVE_SESSION(message) {
    const saved = await saveSession(message.session);
    return { ok: true, session: saved };
  },

  async STORAGE_USAGE() {
    return { ok: true, usage: await storageUsage() };
  },
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const handler = HANDLERS[message?.type];
  if (!handler) {
    sendResponse({ ok: false, reason: 'unknown_message', type: message?.type });
    return false;
  }
  handler(message, sender)
    .then((result) => sendResponse(result))
    .catch((error) => sendResponse({ ok: false, reason: 'handler_error', message: String(error?.message || error) }));
  return true; // keep the channel open for the async response
});

/* ------------------------------- lifecycle ------------------------------- */

chrome.runtime.onInstalled.addListener(async (details) => {
  await chrome.storage.session.set({ [STATE_KEY]: { recording: false, sessionId: null, stepCount: 0, tabId: null, startedAt: 0 } });
  const settings = await getSettings();
  await setSettings(settings);
  if (details.reason === 'install') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/studio/studio.html?welcome=1') }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await setState({ recording: false, tabId: null });
});

// A tab that navigates or closes mid-recording must not leave a stale tabId.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.recording && state.tabId === tabId) await stopRecording();
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-recording') return;
  const state = await getState();
  if (state.recording) {
    await stopRecording();
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await startRecording(tab?.id);
});
