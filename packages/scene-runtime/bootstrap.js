window.__CV_INIT__ = async (props, context) => {
  const scene = window.__CLICKVIDEO_SCENE__;
  if (!scene || typeof scene.init !== 'function' || typeof scene.seek !== 'function' || typeof scene.destroy !== 'function') throw new Error('Scene must expose init, seek and destroy.');
  document.documentElement.dataset.theme = context.theme;
  document.documentElement.style.setProperty('--cv-width', `${context.width}px`);
  document.documentElement.style.setProperty('--cv-height', `${context.height}px`);
  window.__CV_CONTEXT__ = context;
  await scene.init(props || {}, context);
  await document.fonts.ready;
  window.__CV_CLOCK__.syncAnimations();
  window.__CV_READY__ = true;
};
let settledFonts = false;
window.__CV_SEEK__ = async (timeMs, frameState) => {
  if (!window.__CV_READY__) throw new Error('Scene is not initialized.');
  window.__CV_CLOCK__.seek(timeMs, frameState.frameIndex);
  await window.__CLICKVIDEO_SCENE__.seek(timeMs, frameState);
  void document.body.offsetHeight;
  window.__CV_CLOCK__.syncAnimations();
  await window.__CV_CLOCK__.flush();
  if (!settledFonts || document.fonts.status !== 'loaded') {
    await document.fonts.ready;
    await window.__CV_CLOCK__.flush();
    settledFonts = true;
  }
  window.__CV_CLOCK__.syncAnimations();
};
window.__CV_DESTROY__ = () => { window.__CLICKVIDEO_SCENE__?.destroy(); window.__CV_READY__ = false; };
window.addEventListener('message', async (event) => {
  if (event.source !== window.parent || event.data?.type !== 'cv-scene-command') return;
  const { id, action, args = [] } = event.data;
  try {
    if (action === 'init') await window.__CV_INIT__(...args);
    else if (action === 'seek') await window.__CV_SEEK__(...args);
    else if (action === 'destroy') window.__CV_DESTROY__();
    else throw new Error('Unknown scene command.');
    window.parent.postMessage({ type: 'cv-scene-result', id, ok: true }, '*');
  } catch (error) { window.parent.postMessage({ type: 'cv-scene-result', id, ok: false, error: error.message }, '*'); }
});
