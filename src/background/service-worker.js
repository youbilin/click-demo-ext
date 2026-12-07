const SESSION_STATE_KEY = 'clickdemo_active_session';

async function getSessionState() {
  const result = await chrome.storage.session.get(SESSION_STATE_KEY);
  return result[SESSION_STATE_KEY] ?? { recording: false, steps: [] };
}

async function setSessionState(state) {
  await chrome.storage.session.set({ [SESSION_STATE_KEY]: state });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === 'START_RECORDING') {
      await setSessionState({ recording: true, startedAt: Date.now(), steps: [] });
      if (message.tabId) {
        await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          files: ['src/content/recorder.js'],
        });
      }
      sendResponse({ ok: true, recording: true });
      return;
    }

    if (message.type === 'STOP_RECORDING') {
      const state = await getSessionState();
      await setSessionState({ ...state, recording: false });
      sendResponse({ ok: true, recording: false, steps: state.steps });
      return;
    }

    if (message.type === 'RECORD_STEP') {
      const state = await getSessionState();
      if (!state.recording) {
        sendResponse({ ok: false, reason: 'not_recording' });
        return;
      }
      // TODO(P0): Capture screenshot frame via chrome.tabs.captureVisibleTab(sender.tab?.windowId) and persist to IndexedDB.
      const nextSteps = [...state.steps, message.payload];
      await setSessionState({ ...state, steps: nextSteps });
      sendResponse({ ok: true, stepCount: nextSteps.length });
      return;
    }

    if (message.type === 'GET_STATUS') {
      const state = await getSessionState();
      sendResponse({ ok: true, recording: state.recording, stepCount: state.steps.length });
      return;
    }

    sendResponse({ ok: false, reason: 'unknown_message' });
  })();
  return true;
});
