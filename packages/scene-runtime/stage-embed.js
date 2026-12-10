import './stage.js';
const parentOrigin = document.body.dataset.parentOrigin;
const post = (type, detail = {}) => parent.postMessage({ type, ...detail }, parentOrigin);
let pending = null, seeking = false, initialized = false;
async function seekLatest() {
  if (seeking || !initialized || pending === null) return;
  seeking = true;
  try {
    while (pending !== null) {
      const timeMs = pending; pending = null;
      await window.__CV_STAGE__.prepare(timeMs);
      const result = await window.__CV_STAGE__.seek(timeMs, Math.round(timeMs * 60 / 1000), 0, true);
      post('clickvideo.stage.rendered', result);
    }
  } catch (error) { post('clickvideo.stage.error', { message: error.message }); }
  finally { seeking = false; }
}
window.addEventListener('message', (event) => {
  if (event.source !== parent || event.origin !== parentOrigin) return;
  if (event.data?.type === 'clickvideo.stage.seek' && Number.isFinite(event.data.timeMs)) { pending = Math.max(0, event.data.timeMs); seekLatest(); }
});
try {
  const input = await (await fetch(`${document.body.dataset.base}stage-input`)).json();
  const result = await window.__CV_STAGE__.init(input); initialized = true;
  post('clickvideo.stage.ready', result); pending = 0; await seekLatest();
} catch (error) { post('clickvideo.stage.error', { message: error.message }); }
window.addEventListener('pagehide', () => { window.__CV_STAGE__.destroy().catch(() => {}); });
