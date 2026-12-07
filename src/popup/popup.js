const statusEl = document.getElementById('status');
const startBtn = document.getElementById('start-btn');
const stopBtn = document.getElementById('stop-btn');
const studioBtn = document.getElementById('studio-btn');

async function refreshStatus() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS' });
  if (statusEl && res?.ok) {
    statusEl.textContent = res.recording
      ? `Recording... ${res.stepCount} step(s)`
      : `Idle — ${res.stepCount} step(s) captured`;
  }
}

startBtn?.addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.runtime.sendMessage({ type: 'START_RECORDING', tabId: tab?.id });
  await refreshStatus();
});

stopBtn?.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'STOP_RECORDING' });
  await refreshStatus();
});

studioBtn?.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/studio/studio.html') });
});

refreshStatus();
