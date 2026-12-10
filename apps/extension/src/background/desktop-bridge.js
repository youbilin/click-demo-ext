import { loadSession, loadSessionFrames } from '../core/storage.js';
import { prepareExportFrames } from '../core/export-safety.js';
import { processCapturedFrame } from '../core/frame-tools.js';

const KEY = 'clickvideo_desktop_bridge';
export async function pairDesktop(pairingCode) {
  let data; try { data = JSON.parse(atob(String(pairingCode).replaceAll('-', '+').replaceAll('_', '/'))); } catch { throw new Error('Invalid desktop pairing code.'); }
  if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535 || !/^[\w-]{20,100}$/.test(data.code || '')) throw new Error('Invalid desktop pairing code.');
  const response = await fetch(`http://127.0.0.1:${data.port}/v1/bridge/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: data.code }), signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Pairing failed. Copy a fresh code from desktop settings.');
  const proof = await response.json(); await chrome.storage.local.set({ [KEY]: { port: proof.port, token: proof.token } }); return { ok: true, connected: true };
}
export async function desktopStatus() {
  const proof = (await chrome.storage.local.get(KEY))[KEY]; if (!proof) return { ok: true, connected: false, paired: false };
  try { const response = await fetch(`http://127.0.0.1:${proof.port}/v1/health`, { headers: { Authorization: `Bearer ${proof.token}` }, signal: AbortSignal.timeout(1200) }); return { ok: true, connected: response.ok, paired: true }; } catch { return { ok: true, connected: false, paired: true }; }
}
export async function pushToDesktop(id) {
  const proof = (await chrome.storage.local.get(KEY))[KEY]; if (!proof) throw new Error('Pair the desktop Studio first.');
  const session = await loadSession(id); if (!session || session.recordingState === 'recording') throw new Error('Finish recording before sending this project.');
  const stored = await loadSessionFrames(id), frames = Object.fromEntries([...stored].map(([key, value]) => [key, value.dataUrl]));
  const safe = await prepareExportFrames(session, frames, { renderFrame: (url, regions) => processCapturedFrame(url, regions) });
  const response = await fetch(`http://127.0.0.1:${proof.port}/v1/bridge/import-session`, { method: 'POST', headers: { Authorization: `Bearer ${proof.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ session: safe.session, frames: safe.frames }), signal: AbortSignal.timeout(60000) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not send the project. Open desktop Studio and try again.'); return { ok: true, ...result };
}
