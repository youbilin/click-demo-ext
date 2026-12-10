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

import { addStep, createSession, createStep, guessTitle, MAX_STEPS, reconcileStepToFrame } from '../core/model.js';
import { stepFrameAssets } from '../core/frame-assets.js';
import { applyWorkflowPreset } from '../core/workflow-presets.js';
import { recordingIntent, validateRecordingIntent } from '../core/recording-intent.js';
import {
  commitProject,
  listProjectVersions,
  saveSession,
  loadSession,
  listSessions,
  deleteSession,
  saveFrame,
  loadFrame,
  deleteFrame,
  loadSessionFrames,
  storageUsage,
  cleanupUnusedFrames,
  parseImportedBundle,
} from '../core/storage.js';
import { processCapturedFrame } from '../core/frame-tools.js';
import { redactText, detectPiiTypes } from '../core/pii-redactor.js';
import { suggestScaleForStep } from '../core/motion-engine.js';
import { renderTypingStep } from '../core/typing-renderer.js';
import { commitRecordingChange, recoverInterruptedRecordings, retryStorageWrite } from '../core/recording-storage.js';
import { pairDesktop, desktopStatus, pushToDesktop } from './desktop-bridge.js';

const STATE_KEY = 'clickdemo_recording_state';
const SETTINGS_KEY = 'clickdemo_settings';
const RECORDING_INTENT_KEY = 'clickdemo_recording_intent';
const ACTIVE_SESSION_KEY = 'clickdemo_active_session_id';
const PENDING_SAVE_KEY = 'clickdemo_pending_capture';
let volatilePendingSave = null;

// Serialize concurrent RECORD_STEP messages so rapid clicks never overwrite each other.
let recordQueue = Promise.resolve();
let recordingCommands = Promise.resolve();
let stopping = false;
const inputSamplesById = new Map();
const activationByWindow = new Map();

function runRecordingCommand(command) {
  const result = recordingCommands.then(command);
  recordingCommands = result.catch(() => {});
  return result;
}

// Short-lived in-memory frame cache for pre-click & standby screenshots so a
// click on an SPA button, dropdown, modal, or link captures the *pre-click* screen
// (where the clicked button actually sits under the cursor), while staying safely
// under Chrome's 2 calls/sec captureVisibleTab quota.
const MIN_CAPTURE_GAP_MS = 510;
let lastCaptureAt = 0;
let captureQueue = Promise.resolve();
const standbyByTab = new Map();
const tabGenByTab = new Map();
const preCaptureById = new Map();

function bumpTabGen(tabId) {
  if (!tabId) return 0;
  const next = (tabGenByTab.get(tabId) || 0) + 1;
  tabGenByTab.set(tabId, next);
  return next;
}

async function captureActiveTab(tabId, windowId) {
  if (tabId == null || windowId == null) return null;
  const activation = activationByWindow.get(windowId);
  const isTargetActive = async () => {
    const [active] = await chrome.tabs.query({ windowId, active: true });
    return active?.id === tabId && activationByWindow.get(windowId) === activation;
  };
  if (!(await isTargetActive())) return null;
  const image = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 92 });
  return (await isTargetActive()) ? image : null;
}

function safeCaptureRaw(tabId, windowId, options = {}) {
  // Standby refreshes and input finalization share Chrome's rolling capture quota.
  // Reserve each capture only after its predecessor finishes, including quota waits.
  const run = captureQueue.then(() => captureRawInternal(tabId, windowId, options));
  captureQueue = run.catch(() => {});
  return run;
}

async function captureRawInternal(tabId, windowId, { respectQuota = true, waitForQuota = false } = {}) {
  const now = Date.now();
  const elapsed = now - lastCaptureAt;
  if (elapsed < MIN_CAPTURE_GAP_MS) {
    if (waitForQuota) {
      await new Promise((resolve) => setTimeout(resolve, MIN_CAPTURE_GAP_MS - elapsed + 16));
    } else if (respectQuota) {
      return null;
    }
  }
  lastCaptureAt = Date.now();
  try {
    return await captureActiveTab(tabId, windowId);
  } catch (error) {
    const msg = String(error?.message || error);
    // Chrome caps captureVisibleTab at 2 calls/sec. On critical captures, wait once
    // and retry so we never silently leave a step with a blank frame.
    if (waitForQuota && /MAX_CAPTURE_VISIBLE_TAB/i.test(msg)) {
      await new Promise((resolve) => setTimeout(resolve, 540));
      lastCaptureAt = Date.now();
      try {
        return await captureActiveTab(tabId, windowId);
      } catch (retryErr) {
        console.warn('[ClickVideo] captureVisibleTab retry failed:', retryErr?.message || retryErr);
        return null;
      }
    }
    console.warn('[ClickVideo] captureVisibleTab failed:', msg);
    return null;
  }
}

function standbyMatchesPayload(standby, payload) {
  if (!standby?.dataUrl || standby.stale) return false;
  if (payload?.pageUrl && standby.url && standby.url !== payload.pageUrl) return false;
  const sx = Number(payload?.scroll?.x) || 0;
  const sy = Number(payload?.scroll?.y) || 0;
  return Math.abs((standby.scrollX || 0) - sx) <= 6 && Math.abs((standby.scrollY || 0) - sy) <= 6;
}

function prunePreCaptures() {
  if (preCaptureById.size <= 4) return;
  const keys = [...preCaptureById.keys()];
  for (const key of keys.slice(0, keys.length - 4)) preCaptureById.delete(key);
}

const DEFAULT_SETTINGS = {
  autoRedact: true,
  captureFrames: true,
  webpQuality: 0.82,
  defaultScale: 1.55,
  motion: 'smooth',
  embedAutoplay: false,
  workflowPreset: 'product',
  recordingMode: 'smart',
};

/* --------------------------------- state --------------------------------- */

async function getState() {
  const stored = await chrome.storage.session.get(STATE_KEY);
  return stored[STATE_KEY] ?? { recording: false, paused: false, sessionId: null, stepCount: 0, tabId: null, startedAt: 0 };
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
    if (state.storageError) {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
      await chrome.action.setTitle({ title: 'ClickVideo — save failed; open the recorder to retry' });
    } else if (state.recording && state.paused) {
      await chrome.action.setBadgeText({ text: 'II' });
      await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
      await chrome.action.setTitle({ title: `ClickVideo — paused (${state.stepCount || 0} steps)` });
    } else if (state.recording) {
      await chrome.action.setBadgeText({ text: String(Math.min(99, state.stepCount || 0)) });
      await chrome.action.setBadgeBackgroundColor({ color: '#f43f5e' });
      await chrome.action.setTitle({ title: `ClickVideo — recording (${state.stepCount || 0} steps)` });
    } else {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'ClickVideo Studio' });
    }
  } catch {
    /* badge is cosmetic; never let it break the state machine */
  }
}

/* ------------------------------- recording ------------------------------- */

async function saveRecordingCapture(base, next, step, dataUrl) {
  step.captureMutationId = crypto.randomUUID();
  const pending = { base, session: next, stepId: step.id, mutationId: step.captureMutationId,
    frames: typeof dataUrl === 'object' && dataUrl ? dataUrl : dataUrl ? { [step.id]: dataUrl } : {} };
  volatilePendingSave = pending;
  try {
    await chrome.storage.session.set({ [PENDING_SAVE_KEY]: pending });
    return await retryPendingRecordingSave();
  } catch (error) {
    const message = `Could not save this step. Retry after freeing storage. ${String(error?.message || error)}`;
    await setState({ storageError: message, pendingSave: true }).catch(() => updateBadge({ storageError: message }));
    return { ok: false, reason: 'storage_failed', message, pendingSave: true, stepCount: base.steps.length };
  }
}

async function retryPendingRecordingSave() {
  const stored = await chrome.storage.session.get(PENDING_SAVE_KEY);
  const pending = stored[PENDING_SAVE_KEY] || volatilePendingSave;
  if (!pending) return { ok: true, skipped: true };
  const current = await loadSession(pending.base.id);
  if (!current) throw new Error('Recording project is missing.');
  const state = await getState();
  pending.session.recordingState = state.recording ? 'recording' : 'complete';
  // A worker can restart after the transaction committed but before its acknowledgement.
  const acknowledged = current.steps.some((step) => step.id === pending.stepId
    && (pending.mutationId ? step.captureMutationId === pending.mutationId : true));
  const saved = acknowledged ? current
    : await retryStorageWrite(() => commitRecordingChange(pending.base, pending.session, pending.frames));
  await chrome.storage.session.remove(PENDING_SAVE_KEY);
  volatilePendingSave = null;
  await setState({ stepCount: saved.steps.length, storageError: '', pendingSave: false });
  const step = saved.steps.find((row) => row.id === pending.stepId);
  return { ok: true, session: saved, stepCount: saved.steps.length, frameId: step?.frameId || null, piiTypes: step?.piiTypes || [], warning: step?.captureError || '' };
}

async function startRecording(tabId) {
  const previous = await getState();
  if (previous.pendingSave) return { ok: false, reason: 'storage_failed', message: previous.storageError || 'Retry the pending save before starting another recording.' };
  if (!tabId) return { ok: false, reason: 'missing_tab' };
  const settings = await getSettings();
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return { ok: false, reason: 'missing_tab' };

  // Permission denial must leave both the existing project and queued intent untouched.
  try { await chrome.scripting.executeScript({ target: { tabId }, func: () => true }); }
  catch (error) { return { ok: false, reason: 'inject_failed', message: String(error?.message || error) }; }
  const storedIntent = await chrome.storage.session.get(RECORDING_INTENT_KEY);
  const intent = storedIntent[RECORDING_INTENT_KEY] || { kind: 'new' };
  const original = intent.kind !== 'new' ? await loadSession(intent.sessionId) : null;
  validateRecordingIntent(intent, original);

  let session = createSession(applyWorkflowPreset({
    title: guessTitle({ pageTitle: tab?.title, siteUrl: tab?.url }),
    siteUrl: tab?.url || '',
    motion: settings.motion || 'smooth',
    viewport: { width: tab?.width || 1280, height: tab?.height || 800 },
    recordingState: 'recording',
  }, settings.workflowPreset));
  const baselineStepCount = intent.kind === 'continue' ? original.steps.length : 0;
  if (intent.kind === 'continue') session = await commitRecordingChange(original, { ...original, recordingState: 'recording' });
  else {
    if (intent.kind === 'retake') {
      session.retakeTarget = { sessionId: intent.sessionId, stepId: intent.stepId, base: intent.base, applied: false };
      session.title = intent.title || `Retake: ${original.title}`;
    }
    session = await saveSession(session);
  }
  await setState({ recording: true, paused: false, sessionId: session.id, stepCount: baselineStepCount, baselineStepCount, continuing: intent.kind === 'continue', tabId, startedAt: Date.now(), settings, storageError: '', pendingSave: false });
  volatilePendingSave = null;
  await chrome.storage.session.remove(PENDING_SAVE_KEY);
  await chrome.storage.session.set({ [ACTIVE_SESSION_KEY]: session.id });

  if (tabId) {
    // Capture the clean starting screen *before* injecting the overlay pill so
    // even an instant 1ms SPA click immediately after Start has the exact Page 1 frame.
    if (settings.captureFrames && tab?.windowId != null) {
      const gen = bumpTabGen(tabId);
      const initialUrl = await safeCaptureRaw(tab.id, tab.windowId, { respectQuota: false });
      if (initialUrl && tabGenByTab.get(tabId) === gen) {
        standbyByTab.set(tabId, {
          dataUrl: initialUrl,
          url: tab.url || '',
          scrollX: 0,
          scrollY: 0,
          capturedAt: Date.now(),
          stale: false,
        });
      }
    }
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/recorder.js'] });
    } catch (error) {
      // Roll back cleanly so a failed injection never leaves a stuck recording state
      // or an orphan empty session in IndexedDB.
      standbyByTab.delete(tabId);
      await setState({ recording: false, sessionId: null, stepCount: 0, tabId: null, startedAt: 0 });
      if (intent.kind === 'continue') {
        const restored = await commitRecordingChange(session, original);
        intent.base = { revisionId: restored.revisionId, updatedAt: restored.updatedAt };
        await chrome.storage.session.set({ [RECORDING_INTENT_KEY]: intent });
      } else await deleteSession(session.id).catch(() => {});
      return { ok: false, reason: 'inject_failed', message: String(error?.message || error) };
    }
  }
  await chrome.storage.session.remove(RECORDING_INTENT_KEY);
  return { ok: true, sessionId: session.id, baselineStepCount };
}

async function stopRecording({ reason = 'user' } = {}) {
  const state = await getState();
  if (!state.recording) return { ok: true, sessionId: state.sessionId, stepCount: state.stepCount };
  stopping = true;
  try {
    return await finishRecording(state, reason);
  } finally {
    stopping = false;
  }
}

async function finishRecording(initialState, reason) {
  // Finalization remains accepted while stopping; it uses the recording queue, not this command queue.
  if (initialState.tabId) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: initialState.tabId },
        func: async () => { await window.__clickDemoRecorder?.finalizeInput?.(); } });
    } catch { /* The page can close while its last typing step is in flight. */ }
  }
  // Wait for any in-flight step capture to finish before closing the session.
  await recordQueue.catch(() => {});
  const state = await getState();
  if (state.sessionId !== initialState.sessionId) return { ok: false, reason: 'session_changed' };
  const settings = await getSettings();

  let session = state.sessionId ? await loadSession(state.sessionId) : null;

  // Capture the final result screen if the page visually changed after the last click
  // (e.g. confirmation toast, opened settings view, navigated result page), just like
  // Arcade / Supademo / Tango so the demo shows the outcome of the final click.
  if (!state.pendingSave && state.tabId && session && session.steps.length > (state.baselineStepCount || 0) && session.steps.length < MAX_STEPS && settings.captureFrames) {
    try {
      const [evalRes] = await chrome.scripting.executeScript({
        target: { tabId: state.tabId },
        func: () => window.__clickDemoRecorder?.prepareFinalCapture?.() || null,
      });
      const finalInfo = evalRes?.result;
      if (finalInfo?.changed) {
        // Give the compositor two frames to paint without the pill before capture.
        await new Promise((r) => setTimeout(r, 90));
        const tab = await chrome.tabs.get(state.tabId).catch(() => null);
        if (tab?.windowId != null) {
          const rawUrl = await safeCaptureRaw(tab.id, tab.windowId, { respectQuota: false, waitForQuota: true });
          if (rawUrl) {
            const regions = settings.autoRedact ? finalInfo.regions || [] : (finalInfo.regions || []).filter((region) => region.piiTypes?.includes('sensitive_input'));
            const processed = await processCapturedFrame(rawUrl, regions, {
              quality: settings.webpQuality,
              reconcileViewport: finalInfo.viewport || null,
              redaction: { blockSize: 9 },
            });
            const { session: next, added } = addStep(session, {
              kind: 'result',
              label: 'Final result',
              note: '',
              nx: 0.5,
              ny: 0.5,
              x: (finalInfo.viewport?.width || 1280) / 2,
              y: (finalInfo.viewport?.height || 800) / 2,
              viewport: finalInfo.viewport || session.viewport,
              devicePixelRatio: finalInfo.devicePixelRatio || 1,
              scale: 1,
              durationMs: 700,
              regions: processed.regions || [],
              piiTypes: finalInfo.piiTypes || [],
              pageUrl: finalInfo.pageUrl || session.siteUrl,
            });
            if (added) {
              const step = next.steps[next.steps.length - 1];
              step.captureStatus = 'ready';
              const saved = await saveRecordingCapture(session, next, step, processed.dataUrl);
              if (saved.ok) session = saved.session;
            }
          }
        }
      }
    } catch {
      /* tab may have navigated cross-origin or closed */
    }
  }

  if (state.tabId) {
    standbyByTab.delete(state.tabId);
    bumpTabGen(state.tabId);
    try {
      await chrome.scripting.executeScript({
        target: { tabId: state.tabId },
        func: () => window.__clickDemoRecorder?.stop?.(),
      });
    } catch {
      /* tab may already be gone */
    }
  }
  preCaptureById.clear();
  inputSamplesById.clear();

  const finishedState = await getState();
  if (session && !finishedState.pendingSave) {
    if (!session.steps.length && !state.continuing) {
      await deleteSession(session.id).catch(() => {});
      await setState({ recording: false, paused: false, tabId: null, sessionId: null, stepCount: 0 });
      return { ok: true, sessionId: null, stepCount: 0, discarded: true, settings };
    }
    session = await retryStorageWrite(() => commitRecordingChange(session, { ...session, recordingState: 'complete' }));
  }
  await setState({ recording: false, paused: false, tabId: null, stepCount: session?.steps.length || 0 });
  if (reason === 'cross_origin') {
    try {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
      await chrome.action.setTitle({ title: 'ClickVideo — recording stopped after cross-origin navigation (saved locally)' });
      setTimeout(() => {
        chrome.action.setBadgeText({ text: '' }).catch(() => {});
      }, 6000);
    } catch {
      /* ignore */
    }
  }
  let desktopPush = null;
  if (!finishedState.pendingSave && settings.desktopAutoPush && session?.steps.length) {
    try { desktopPush = await pushToDesktop(session.id); } catch (error) { desktopPush = { ok: false, message: String(error.message) }; }
  }
  return { ok: !finishedState.pendingSave, sessionId: state.sessionId, stepCount: session?.steps?.length || 0, settings, desktopPush, pendingSave: Boolean(finishedState.pendingSave), message: finishedState.storageError || '' };
}

/**
 * Captures (or selects the pre-click / standby capture of) the visible tab and
 * returns a redacted, WebP-compressed frame. Reconciles auto-detected PII regions
 * against the actual captured bitmap size *before* pixel redaction so vertical
 * viewport/chrome mismatches never shift the blur box.
 */
async function captureFrameFor(tabId, windowId, stepInput, settings) {
  if (!settings.captureFrames) return null;
  try {
    const preEntry = stepInput?.preCaptureId ? preCaptureById.get(stepInput.preCaptureId) : null;
    if (preEntry?.promise) {
      await preEntry.promise.catch(() => {});
    }
    if (stepInput?.preCaptureId) preCaptureById.delete(stepInput.preCaptureId);

    // Bump generation so any in-flight standby capture started *before* this click
    // can never overwrite the post-click standby slot.
    bumpTabGen(tabId);

    const standby = tabId ? standbyByTab.get(tabId) : null;
    const standbyOk = standbyMatchesPayload(standby, stepInput);

    let dataUrl = null;
    // If the click's own SPA handler mutated the DOM *before* PRE_CAPTURE finished
    // (common on instant clicks / fast taps), prefer the pre-click standby snapshot
    // so the screenshot still shows the button right under the cursor!
    if ((stepInput?.domMutatedBeforePreCapture || stepInput?.useStandby) && standbyOk && !stepInput?.domDirtyBeforeClick) {
      dataUrl = standby.dataUrl;
    } else if (preEntry?.dataUrl) {
      dataUrl = preEntry.dataUrl;
    } else if (standbyOk && (stepInput?.domMutatedBeforePreCapture || stepInput?.useStandby)) {
      dataUrl = standby.dataUrl;
    } else {
      dataUrl = await safeCaptureRaw(tabId, windowId, { respectQuota: false, waitForQuota: true });
      if (!dataUrl && standbyOk) dataUrl = standby.dataUrl;
    }

    if (standby && stepInput?.domMutatedDuringClick) {
      standby.stale = true;
    }
    if (!dataUrl) return null;

    const regions = captureRegions(stepInput, settings);
    const processed = await processCapturedFrame(dataUrl, regions, {
      quality: settings.webpQuality,
      reconcileViewport: stepInput?.viewport || null,
      redaction: { blockSize: 9 },
      prepareCanvas: stepInput.input ? (canvas) => renderTypingStep(canvas.getContext('2d'), createStep(stepInput), -1,
        { width: canvas.width, height: canvas.height, drawInitial: true }) : null,
    });
    return {
      dataUrl: processed.dataUrl,
      width: processed.width,
      height: processed.height,
      rawWidth: processed.rawWidth,
      rawHeight: processed.rawHeight,
      regions: processed.regions,
      report: processed.report,
    };
  } catch (error) {
    console.warn('[ClickVideo] frame capture failed:', error?.message || error);
    return null;
  }
}

async function recordStepInternal(payload, sender) {
  const state = await getState();
  if (!state.recording || state.paused || !state.sessionId || sender?.tab?.id !== state.tabId) {
    return { ok: false, reason: state.paused ? 'paused' : 'not_recording' };
  }

  const session = await loadSession(state.sessionId);
  if (!session) return { ok: false, reason: 'session_missing' };
  if (state.pendingSave) return { ok: false, reason: 'storage_failed', message: state.storageError, stepCount: session.steps.length };
  if (payload?.id && session.steps.some((step) => step.id === payload.id)) {
    return { ok: true, stepCount: session.steps.length, duplicate: true };
  }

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

  const frame = sender.tab.active === false ? null : await captureFrameFor(tabId, windowId, payload, settings);

  const label = redactText(payload?.label || '');
  const note = redactText(payload?.note || '');
  const piiTypes = detectPiiTypes(`${payload?.label || ''} ${payload?.textSnippet || ''}`);

  const stepViewport = payload?.viewport || { width: session.viewport?.width || 1280, height: session.viewport?.height || 800 };
  const autoScale = suggestScaleForStep(payload, stepViewport);
  const zoomEnabled = payload?.kind === 'result' ? false : autoScale > 1.04;

  const { session: next, added } = addStep(session, {
    ...payload,
    source: 'browser',
    label,
    note,
    viewport: stepViewport,
    zoomEnabled,
    scale: payload?.scale ?? autoScale,
    regions: captureRegions(payload, settings),
  });
  if (!added) return { ok: false, reason: 'step_limit_reached' };

  const step = next.steps[next.steps.length - 1];
  step.captureStatus = frame ? 'ready' : settings.captureFrames ? 'missing' : 'disabled';
  step.captureError = step.captureStatus === 'missing' ? 'Screenshot unavailable. Retake or replace this frame in Studio.' : '';
  if (frame) {
    if (frame.width && frame.height) {
      // `window.innerHeight` and the captured frame can disagree by a scrollbar
      // or browser-chrome rounding. The frame is ground truth, so re-derive the
      // normalized click point from it; regions were already reconciled & merged
      // inside `processCapturedFrame` before destructive baking.
      const reconciled = reconcileStepToFrame(step, {
        width: frame.rawWidth || frame.width,
        height: frame.rawHeight || frame.height,
      });
      Object.assign(step, reconciled);
      if (Array.isArray(frame.regions)) {
        step.regions = frame.regions;
      }
      next.viewport = { width: step.viewport.width, height: step.viewport.height };
    }
  }
  step.piiTypes = [...new Set([...(step.piiTypes || []), ...piiTypes])];

  return saveRecordingCapture(session, next, step, frame?.dataUrl);
}

function recordStep(payload, sender) {
  if (stopping) return Promise.resolve({ ok: false, reason: 'not_recording' });
  const run = recordQueue.then(() => recordStepInternal(payload, sender));
  recordQueue = run.catch(() => {});
  return run;
}

function captureRegions(payload, settings) {
  const protectedRegions = createStep(payload).regions.filter((region) => region.piiTypes.includes('sensitive_input'));
  return [...(settings.autoRedact ? payload?.regions || [] : []), ...protectedRegions];
}

async function captureInputSample(payload, sender) {
  const state = await getState();
  if (!state.recording || state.paused || state.pendingSave || sender?.tab?.id !== state.tabId || sender.tab.active === false) return { ok: false, reason: state.paused ? 'paused' : 'not_recording' };
  const settings = await getSettings();
  if (!settings.captureFrames || payload.input?.masked) return { ok: true, skipped: true };
  const samples = inputSamplesById.get(payload.id) || [];
  if (samples.length >= 60) return { ok: true, skipped: true };
  const raw = await safeCaptureRaw(state.tabId, sender.tab.windowId, { respectQuota: true });
  if (!raw) return { ok: true, skipped: true };
  const frame = await processCapturedFrame(raw, captureRegions(payload, settings), { quality: settings.webpQuality, reconcileViewport: payload.viewport });
  samples.push({ timeMs: Math.max(0, Date.now() - payload.timestamp), dataUrl: frame.dataUrl });
  inputSamplesById.set(payload.id, samples);
  return { ok: true, captured: true, timeMs: samples.at(-1).timeMs };
}

async function finalizeInputInternal(payload, sender) {
  const state = await getState();
  if (!state.recording || !state.sessionId || sender?.tab?.id !== state.tabId) return { ok: false, reason: 'not_recording' };
  if (state.pendingSave) return { ok: false, reason: 'storage_failed', message: state.storageError };
  const base = await loadSession(state.sessionId);
  const index = base?.steps.findIndex((step) => step.id === payload.id) ?? -1;
  if (index < 0) return { ok: false, reason: 'input_step_missing' };
  const settings = await getSettings();
  const samples = inputSamplesById.get(payload.id) || [];
  const input = { ...payload.input, ...(samples.length && !payload.input?.masked ? {
    renderMode: 'micro-clip', microFrames: samples.map((frame) => ({ timeMs: frame.timeMs, src: null })),
  } : {}) };
  const step = createStep({ ...base.steps[index], input, regions: [
    ...base.steps[index].regions, ...captureRegions(payload, settings).map((region) => ({ ...region, baked: false })),
  ] });
  const frames = {};
  if (settings.captureFrames && sender.tab.active !== false) {
    const raw = await safeCaptureRaw(state.tabId, sender.tab.windowId, { respectQuota: false, waitForQuota: true });
    if (raw) {
      const after = await processCapturedFrame(raw, step.regions, { quality: settings.webpQuality, reconcileViewport: step.viewport });
      frames[`${step.id}:after`] = after.dataUrl;
    } else step.captureError = 'Input after-frame unavailable; the editable typing animation is preserved.';
    // Newly detected PII also covers the starting frame and every earlier suggestion sample.
    if (step.input?.masked && step.frameId) {
      const before = await loadFrame(step.frameId);
      if (before) frames[step.id] = (await processCapturedFrame(before.dataUrl, step.regions, { quality: settings.webpQuality })).dataUrl;
    }
    if (!step.input?.masked) {
      for (const [i, sample] of samples.entries()) frames[`${step.id}:micro:${i}`] =
        (await processCapturedFrame(sample.dataUrl, step.regions, { quality: settings.webpQuality })).dataUrl;
    }
    // Bake only if every referenced image was actually protected in this transaction.
    if (step.input?.masked && frames[step.id]) step.regions = step.regions.map((region) => ({ ...region, baked: true }));
  }
  const next = createSession({ ...base, steps: base.steps.map((item, i) => i === index ? step : item) });
  const result = await saveRecordingCapture(base, next, next.steps[index], frames);
  if (result.ok) inputSamplesById.delete(step.id);
  return result;
}

async function undoLastStepInternal() {
  const state = await getState();
  if (!state.recording || !state.sessionId) return { ok: false, reason: 'not_recording' };
  if (state.pendingSave) return { ok: false, reason: 'storage_failed', message: state.storageError };
  const base = await loadSession(state.sessionId);
  if (!base) return { ok: false, reason: 'session_missing' };
  const minSteps = state.baselineStepCount || 0;
  if (base.steps.length <= minSteps) {
    return { ok: true, skipped: true, stepCount: base.steps.length };
  }
  const removed = base.steps[base.steps.length - 1];
  const next = createSession({ ...base, steps: base.steps.slice(0, -1), recordingState: state.paused ? 'paused' : 'recording' });
  const saved = await retryStorageWrite(() => commitRecordingChange(base, next));
  if (removed) {
    for (const asset of stepFrameAssets(removed)) {
      if (asset.frameId) await deleteFrame(asset.frameId).catch(() => {});
    }
  }
  await setState({ stepCount: saved.steps.length });
  return { ok: true, undone: true, stepCount: saved.steps.length };
}

async function captureManualResultInternal(payload, sender) {
  const state = await getState();
  if (!state.recording || !state.sessionId) return { ok: false, reason: 'not_recording' };
  if (state.pendingSave) return { ok: false, reason: 'storage_failed', message: state.storageError };
  const base = await loadSession(state.sessionId);
  if (!base) return { ok: false, reason: 'session_missing' };
  if (base.steps.length >= MAX_STEPS) return { ok: false, reason: 'step_limit_reached', stepCount: base.steps.length };
  const settings = await getSettings();
  const tabId = sender?.tab?.id ?? state.tabId;
  const tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
  const vp = payload?.viewport || base.viewport || { width: tab?.width || 1280, height: tab?.height || 800 };
  let frameDataUrl = null;
  let processedRegions = [];
  if (settings.captureFrames && tab?.windowId != null) {
    const raw = await safeCaptureRaw(tab.id, tab.windowId, { respectQuota: false, waitForQuota: true });
    if (raw) {
      const regions = captureRegions(payload || {}, settings);
      const processed = await processCapturedFrame(raw, regions, {
        quality: settings.webpQuality,
        reconcileViewport: vp,
        redaction: { blockSize: 9 },
      });
      frameDataUrl = processed.dataUrl;
      processedRegions = processed.regions || [];
    }
  }
  const { session: next, added } = addStep(base, {
    kind: 'result',
    source: 'browser',
    label: payload?.label || 'Result overview',
    note: '',
    nx: 0.5,
    ny: 0.5,
    x: vp.width / 2,
    y: vp.height / 2,
    viewport: vp,
    devicePixelRatio: payload?.devicePixelRatio || 1,
    zoomEnabled: false,
    scale: 1,
    durationMs: 700,
    regions: processedRegions,
    piiTypes: payload?.piiTypes || [],
    pageUrl: payload?.pageUrl || tab?.url || base.siteUrl,
  });
  if (!added) return { ok: false, reason: 'step_limit_reached', stepCount: base.steps.length };
  const step = next.steps[next.steps.length - 1];
  step.captureStatus = frameDataUrl ? 'ready' : settings.captureFrames ? 'missing' : 'disabled';
  return saveRecordingCapture(base, next, step, frameDataUrl);
}

function queueInput(operation, payload, sender) {
  const run = recordQueue.then(() => operation(payload, sender));
  recordQueue = run.catch(() => {});
  return run;
}

/* -------------------------------- messages -------------------------------- */

const HANDLERS = {
  async PAIR_DESKTOP(message, sender) {
    if (!sender?.url?.startsWith(chrome.runtime.getURL('src/popup/'))) return { ok: false, reason: 'not_allowed' };
    return pairDesktop(message.pairingCode);
  },
  async DESKTOP_STATUS(_message, sender) {
    if (!sender?.url?.startsWith(chrome.runtime.getURL('src/'))) return { ok: false, reason: 'not_allowed' };
    return desktopStatus();
  },
  async PUSH_TO_DESKTOP(message, sender) {
    if (!sender?.url?.startsWith(chrome.runtime.getURL('src/'))) return { ok: false, reason: 'not_allowed' };
    return pushToDesktop(message.id);
  },
  async PING() {
    return { ok: true, pong: true };
  },

  async GET_STATUS() {
    const state = await getState();
    const settings = await getSettings();
    const session = state.sessionId ? await loadSession(state.sessionId) : null;
    const stored = await chrome.storage.session.get(RECORDING_INTENT_KEY);
    return { ok: true, ...state, stepCount: session?.steps.length || 0, settings, recordingIntent: stored[RECORDING_INTENT_KEY] || null };
  },

  async RETRY_RECORDING_SAVE() {
    return runRecordingCommand(async () => {
      await recordQueue;
      try { return await retryPendingRecordingSave(); } catch (error) {
        const message = String(error?.message || error);
        await setState({ storageError: message, pendingSave: true });
        return { ok: false, reason: 'storage_failed', message, pendingSave: true };
      }
    });
  },

  async START_RECORDING(message) {
    return runRecordingCommand(async () => {
      const state = await getState();
      if (state.recording) return { ok: true, alreadyRecording: true, sessionId: state.sessionId };
      return startRecording(message.tabId);
    });
  },

  async QUEUE_RECORDING(message, sender) {
    if (!sender?.url?.startsWith(chrome.runtime.getURL('src/studio/'))) return { ok: false, reason: 'not_allowed' };
    return runRecordingCommand(async () => {
      const state = await getState();
      if (state.recording || state.pendingSave) return { ok: false, reason: 'recording_in_progress' };
      const intent = recordingIntent(message.options);
      validateRecordingIntent(intent, intent.kind !== 'new' ? await loadSession(intent.sessionId) : null);
      await chrome.storage.session.set({ [RECORDING_INTENT_KEY]: intent });
      return { ok: true, intent };
    });
  },

  async CANCEL_QUEUED_RECORDING() {
    await chrome.storage.session.remove(RECORDING_INTENT_KEY);
    return { ok: true };
  },

  async STOP_RECORDING() {
    return runRecordingCommand(() => stopRecording());
  },

  async PAUSE_RECORDING() {
    return runRecordingCommand(async () => {
      const state = await getState();
      if (!state.recording) return { ok: false, reason: 'not_recording' };
      const next = await setState({ paused: true });
      if (state.tabId) {
        chrome.scripting.executeScript({
          target: { tabId: state.tabId },
          func: () => window.__clickDemoRecorder?.setPaused?.(true),
        }).catch(() => {});
      }
      return { ok: true, paused: true, stepCount: next.stepCount };
    });
  },

  async RESUME_RECORDING() {
    return runRecordingCommand(async () => {
      const state = await getState();
      if (!state.recording) return { ok: false, reason: 'not_recording' };
      const next = await setState({ paused: false });
      if (state.tabId) {
        chrome.scripting.executeScript({
          target: { tabId: state.tabId },
          func: () => window.__clickDemoRecorder?.setPaused?.(false),
        }).catch(() => {});
      }
      return { ok: true, paused: false, stepCount: next.stepCount };
    });
  },

  async UNDO_LAST_STEP() {
    return queueInput(() => undoLastStepInternal());
  },

  async CAPTURE_RESULT_STEP(message, sender) {
    return queueInput(captureManualResultInternal, message.payload, sender);
  },

  async TOGGLE_RECORDING(message) {
    return runRecordingCommand(async () => {
      const state = await getState();
      return state.recording ? stopRecording() : startRecording(message.tabId);
    });
  },

  async REFRESH_STANDBY(message, sender) {
    const state = await getState();
    if (stopping || !state.recording || sender?.tab?.id !== state.tabId) {
      return { ok: false, reason: 'not_recording' };
    }
    const settings = await getSettings();
    if (!settings.captureFrames) return { ok: true, skipped: true };
    const tabId = sender?.tab?.id ?? state.tabId;
    const windowId = sender?.tab?.windowId;
    const gen = tabId ? (tabGenByTab.get(tabId) || 0) : 0;
    const dataUrl = await safeCaptureRaw(state.tabId, windowId, { respectQuota: true });
    if (!dataUrl) return { ok: true, skipped: true };
    // Drop the capture if a click happened while it was in flight.
    if (!stopping && tabId && (tabGenByTab.get(tabId) || 0) === gen) {
      standbyByTab.set(tabId, {
        dataUrl,
        url: message.payload?.pageUrl || '',
        scrollX: Number(message.payload?.scroll?.x) || 0,
        scrollY: Number(message.payload?.scroll?.y) || 0,
        capturedAt: Date.now(),
        stale: false,
      });
    }
    return { ok: true };
  },

  async PRE_CAPTURE(message, sender) {
    const state = await getState();
    if (stopping || !state.recording || sender?.tab?.id !== state.tabId) {
      return { ok: false, reason: 'not_recording' };
    }
    const settings = await getSettings();
    if (!settings.captureFrames) return { ok: true, skipped: true };
    const preCaptureId = message.payload?.preCaptureId;
    if (!preCaptureId) return { ok: false, reason: 'missing_id' };
    const windowId = sender?.tab?.windowId;
    const entry = {
      dataUrl: null,
      url: message.payload?.pageUrl || '',
      scrollX: Number(message.payload?.scroll?.x) || 0,
      scrollY: Number(message.payload?.scroll?.y) || 0,
      promise: null,
    };
    entry.promise = safeCaptureRaw(state.tabId, windowId, { respectQuota: true }).then((url) => {
      entry.dataUrl = url;
      return url;
    });
    preCaptureById.set(preCaptureId, entry);
    prunePreCaptures();
    await entry.promise;
    return { ok: true, captured: Boolean(entry.dataUrl) };
  },

  async RECORD_STEP(message, sender) {
    return await recordStep(message.payload, sender);
  },

  async BEGIN_INPUT(message, sender) { return recordStep(message.payload, sender); },
  async FINALIZE_INPUT(message, sender) { return queueInput(finalizeInputInternal, message.payload, sender); },
  async CAPTURE_INPUT_SAMPLE(message, sender) { return queueInput(captureInputSample, message.payload, sender); },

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
        projectId: s.projectId,
        archivedAt: s.archivedAt || null,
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

  async LIST_PROJECT_VERSIONS({ id }) {
    return { ok: true, versions: await listProjectVersions(id) };
  },

  async COMMIT_PROJECT({ guard, entries }) {
    const state = await getState();
    if (state.recording && state.sessionId === guard?.id) return { ok: false, reason: 'recording_in_progress' };
    return { ok: true, session: await commitProject({ guard, entries }) };
  },

  async GET_FRAME(message) {
    const frame = await loadFrame(message.id);
    return frame ? { ok: true, frame } : { ok: false, reason: 'not_found' };
  },

  async SAVE_FRAME(message) {
    const { sessionId, stepId, dataUrl, width, height, mime, previousFrameId } = message;
    if (!sessionId || !stepId || !dataUrl) return { ok: false, reason: 'invalid_frame' };
    const frameId = await saveFrame({ sessionId, stepId, dataUrl, width, height, mime: mime || 'image/webp' });
    if (previousFrameId && previousFrameId !== frameId) await deleteFrame(previousFrameId).catch(() => {});
    return { ok: true, frameId };
  },

  async DELETE_FRAME(message) {
    if (!message.id) return { ok: false, reason: 'missing_id' };
    await deleteFrame(message.id);
    return { ok: true };
  },

  async IMPORT_BUNDLE(message) {
    const { session, frames } = parseImportedBundle(message.bundle || {});
    const saved = await commitProject({ entries: [{ session, frames }] });
    return { ok: true, session: saved, frameCount: Object.keys(frames).length };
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
  async CLEANUP_STORAGE() {
    return { ok: true, cleanup: await cleanupUnusedFrames() };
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
  await recoverInterruptedRecordings();
  await chrome.storage.session.set({ [STATE_KEY]: { recording: false, sessionId: null, stepCount: 0, tabId: null, startedAt: 0 } });
  const settings = await getSettings();
  await setSettings(settings);
  if (details.reason === 'install') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/studio/studio.html?welcome=1') }).catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(async () => {
  const recoveredSessionIds = await recoverInterruptedRecordings();
  await setState({ recording: false, tabId: null, recoveredSessionIds, storageError: '', pendingSave: false });
});

// A tab that closes mid-recording must not leave a stale tabId.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await runRecordingCommand(async () => {
    const state = await getState();
    if (state.recording && state.tabId === tabId) await stopRecording();
    tabGenByTab.delete(tabId);
  });
});

chrome.tabs.onActivated.addListener(({ windowId }) => {
  activationByWindow.set(windowId, Symbol());
});
chrome.windows.onRemoved.addListener((windowId) => activationByWindow.delete(windowId));

// Re-inject the recorder after same-origin navigations during an active recording.
// If Chrome revoked activeTab (cross-origin navigation), stop cleanly rather than
// leaving the badge stuck on REC with no live recorder.
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete') return;
  await runRecordingCommand(async () => {
    const state = await getState();
    if (!state.recording || state.tabId !== tabId) return;
    try {
      const settings = await getSettings();
      if (settings.captureFrames && tab?.windowId != null) {
        const gen = bumpTabGen(tabId);
        const navUrl = await safeCaptureRaw(tab.id, tab.windowId, { respectQuota: false });
        if (navUrl && tabGenByTab.get(tabId) === gen) {
          standbyByTab.set(tabId, {
            dataUrl: navUrl,
            url: tab.url || '',
            scrollX: 0,
            scrollY: 0,
            capturedAt: Date.now(),
            stale: false,
          });
        }
      }
      await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content/recorder.js'] });
    } catch (error) {
      console.warn('[ClickVideo] Recorder reinjection failed:', error?.message || error);
      await stopRecording({ reason: 'cross_origin' });
    }
  });
});

chrome.commands?.onCommand.addListener(async (command) => {
  if (command !== 'toggle-recording') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await HANDLERS.TOGGLE_RECORDING({ tabId: tab?.id });
});
