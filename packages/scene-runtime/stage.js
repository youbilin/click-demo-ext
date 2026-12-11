import { buildTimeline, sampleTimelineState } from '../core/motion-engine.js';
import { drawTimelineFrame } from '../core/mp4-muxer.js';
import { balanceCaptionLines } from '../core/captions.js';
let project, timeline, frames, baseUrl, width, height;
const visualRoot = document.getElementById('visual'), capture = document.getElementById('capture'), clip = document.getElementById('clip'), webcam = document.getElementById('webcam'), captions = document.getElementById('captions');
const glowVeil = document.createElement('div'); glowVeil.className = 'stage-glow-veil'; visualRoot.append(glowVeil);
const sceneFrames = new Map(), videos = new Map(), commands = new Map(); let commandId = 0, lastSceneId = null, fontsSettled = false;
const loadImage = (src) => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image); image.onerror = () => reject(new Error('Captured frame cannot be decoded.')); image.src = src; });
const assetUrl = (src) => src?.startsWith('data:') ? src : `${baseUrl}asset/${src}`;
window.addEventListener('message', (event) => {
  if (event.data?.type !== 'cv-scene-result') return;
  const request = commands.get(event.data.id); if (!request || request.source !== event.source) return;
  commands.delete(event.data.id); clearTimeout(request.timer); event.data.ok ? request.resolve() : request.reject(new Error(event.data.error));
});
function sceneCommand(iframe, action, args, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const id = ++commandId, timer = setTimeout(() => { commands.delete(id); reject(new Error(`Scene ${action} exceeded ${timeoutMs}ms.`)); }, timeoutMs);
    commands.set(id, { source: iframe.contentWindow, resolve, reject, timer }); iframe.contentWindow.postMessage({ type: 'cv-scene-command', id, action, args }, '*');
  });
}
async function getScene(scene) {
  let iframe = sceneFrames.get(scene.id);
  if (!iframe) {
    iframe = document.createElement('iframe'); iframe.setAttribute('sandbox', 'allow-scripts'); iframe.style.visibility = 'hidden';
    const ready = new Promise((resolve, reject) => { iframe.onload = resolve; iframe.onerror = () => reject(new Error('Scene page failed to load.')); });
    iframe.src = `${baseUrl}scene/${scene.id}`; document.getElementById('visual').append(iframe); await ready;
    await sceneCommand(iframe, 'init', [scene.props || {}, { width, height, fps: project.canvas.fps, durationMs: scene.originalDurationMs || scene.durationMs, theme: scene.theme || project.canvas.theme,
      assetsBaseUrl: `${baseUrl}asset/${scene.assetsBase || `scenes/${scene.id}/assets/`}` }], 10000);
    sceneFrames.set(scene.id, iframe);
    if (sceneFrames.size > 3) { const [oldId, old] = sceneFrames.entries().next().value; await sceneCommand(old, 'destroy', []); old.remove(); sceneFrames.delete(oldId); }
  }
  return iframe;
}
async function mediaFrame(video, src, timeMs) {
  if (video.dataset.src !== src) {
    video.dataset.src = src;
    const ready = new Promise((resolve, reject) => { video.onloadeddata = resolve; video.onerror = () => reject(new Error('Video asset cannot be decoded.')); });
    video.src = assetUrl(src); video.load(); await ready;
  }
  const target = Math.max(0, Math.min((video.duration || 0) - .001, timeMs / 1000));
  if (Math.abs(video.currentTime - target) > .0002) { const ready = new Promise((resolve) => { video.onseeked = resolve; }); video.currentTime = target; await ready; }
  return video;
}
function intersection(a, b) { return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)); }
async function drawWebcam(timeMs, state) {
  const ctx = webcam.getContext('2d'); ctx.clearRect(0, 0, width, height);
  for (const track of project.tracks.webcam || []) {
    if (track.hidden || timeMs < track.startMs || timeMs >= track.endMs) continue;
    let video = videos.get(track.id); if (!video) { video = document.createElement('video'); video.muted = true; video.preload = 'auto'; videos.set(track.id, video); }
    await mediaFrame(video, track.src, (track.trimStartMs || 0) + timeMs - track.startMs);
    const layout = { defaultCorner: 'bottom-right', sizeFraction: .22, autoDodgeTarget: true, ...track.layout,
      ...track.layout?.overrides?.find((item) => timeMs >= item.startMs && timeMs < item.endMs) };
    const size = Math.min(width, height) * layout.sizeFraction, pad = Math.min(width, height) * .035;
    const boxes = [{ x: pad, y: pad }, { x: width - size - pad, y: pad }, { x: pad, y: height - size - pad }, { x: width - size - pad, y: height - size - pad }].map((box) => ({ ...box, w: size, h: size }));
    const names = ['top-left', 'top-right', 'bottom-left', 'bottom-right']; let box = boxes[Math.max(0, names.indexOf(layout.defaultCorner))];
    if (layout.mode === 'full-screen') box = { x: 0, y: 0, w: width, h: height };
    else if (layout.mode === 'split-left' || layout.mode === 'split-right') box = { x: layout.mode === 'split-right' ? width * .55 : 0, y: 0, w: width * .45, h: height };
    else if (layout.autoDodgeTarget && state.targetRectStage) {
      const target = state.targetRectStage, avoid = { x: target.x * width, y: target.y * height, w: target.w * width, h: target.h * height };
      if (intersection(box, avoid) > 0) box = boxes.reduce((best, item) => intersection(item, avoid) < intersection(best, avoid) ? item : best, box);
    }
    ctx.save(); ctx.beginPath();
    if (track.mask === 'circle' && box.w === box.h) ctx.arc(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, 0, Math.PI * 2);
    else ctx.roundRect(box.x, box.y, box.w, box.h, track.radiusPx ?? 24);
    ctx.clip();
    const scale = Math.max(box.w / video.videoWidth, box.h / video.videoHeight), w = video.videoWidth * scale, h = video.videoHeight * scale;
    ctx.drawImage(video, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h); ctx.restore();
  }
}
function drawCaptions(timeMs, state) {
  captions.replaceChildren(); const cue = (project.tracks.captions || []).find((item) => timeMs >= item.startMs && timeMs < item.endMs);
  if (!cue) return null;
  const smooth = (x) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };
  const style = timeline.director.captionStyle, block = document.createElement('div');
  block.className = `caption-cue caption-${style.template || 'apple-glass'}`;
  block.style.fontSize = `${style.fontSize * width / 1920}px`; block.style.fontFamily = style.fontFamily;
  block.style.background = style.template === 'minimal-outline' ? 'transparent' : style.template === 'apple-glass' ? 'rgba(13, 18, 30, 0.78)' : 'rgba(11, 17, 35, 0.88)';
  const showTop = style.position.startsWith('top') || (style.autoAvoidTarget && state.targetRectStage?.y > .68); captions.style.top = showTop ? '7%' : ''; captions.style.bottom = showTop ? '' : '7%';
  let activeWord = null;
  const accent = style.accentColor || '#38bdf8';
  const lines = balanceCaptionLines(cue.words || [], 16);
  for (const lineWords of lines) {
    const lineEl = document.createElement('span'); lineEl.className = 'caption-line';
    for (const [index, word] of lineWords.entries()) {
      const span = document.createElement('span'); span.className = `caption-word${word.emphasis ? ' emphasis' : ''}`;
      const gap = index && !/\p{Script=Han}/u.test(word.word + lineWords[index - 1].word) ? ' ' : '';
      span.textContent = `${gap}${word.word}`;
      const spanMs = Math.max(1, word.endMs - word.startMs);
      const rawP = (timeMs - word.startMs) / spanMs;
      const active = rawP >= 0 && rawP < 1;
      const spoken = rawP >= 1;
      const p = smooth(rawP);
      if (style.template === 'kinetic-pop') {
        if (active) {
          const lift = Math.sin(Math.PI * p);
          span.style.color = accent;
          span.style.transform = `translateY(${(-2.2 * lift).toFixed(2)}px) scale(${(1 + .055 * lift + (word.emphasis ? .04 : 0)).toFixed(4)})`;
        } else if (spoken || word.emphasis) {
          span.style.color = word.emphasis ? accent : '#ffffff';
          if (word.emphasis) span.style.transform = 'scale(1.04)';
        } else {
          span.style.color = 'rgba(255, 255, 255, 0.56)';
        }
      } else if (active) {
        const sweep = Math.round(p * 100);
        const feather = Math.min(100, sweep + 30);
        span.style.backgroundImage = `linear-gradient(90deg, #ffffff 0%, ${accent} ${sweep}%, rgba(255,255,255,0.58) ${feather}%)`;
        span.style.webkitBackgroundClip = 'text';
        span.style.backgroundClip = 'text';
        span.style.color = 'transparent';
        span.style.textShadow = 'none';
        span.style.transform = `translateY(${(-1.0 * Math.sin(Math.PI * p)).toFixed(2)}px)${word.emphasis ? ' scale(1.04)' : ''}`;
      } else if (spoken) {
        const trail = 1 - smooth((timeMs - word.endMs) / 220);
        if (word.emphasis) {
          span.style.color = accent;
          span.style.transform = 'scale(1.03)';
        } else if (trail > 0.02) {
          span.style.color = `color-mix(in srgb, ${accent} ${Math.round(trail * 42)}%, #ffffff)`;
        } else {
          span.style.color = '#ffffff';
        }
      } else {
        const pre = smooth((timeMs - (word.startMs - 110)) / 110);
        span.style.color = word.emphasis ? accent : `rgba(255, 255, 255, ${(0.56 + 0.16 * pre).toFixed(3)})`;
      }
      if (active) activeWord = word.word; lineEl.append(span);
    }
    block.append(lineEl);
  }
  if (!cue.words?.length) block.textContent = cue.text;
  if (style.template === 'dual-lang' && cue.translation) { const translation = document.createElement('span'); translation.className = 'caption-translation'; translation.textContent = cue.translation; block.append(translation); }
  const inP = smooth((timeMs - cue.startMs) / 140), outP = smooth((cue.endMs - timeMs) / 120);
  block.style.opacity = (inP * outP).toFixed(4);
  block.style.transform = `translateY(${((1 - inP) * 6).toFixed(2)}px)`;
  captions.append(block); return activeWord;
}
function resetLayerStyle(el) {
  if (!el) return;
  el.style.opacity = ''; el.style.transform = ''; el.style.clipPath = ''; el.style.filter = ''; el.style.zIndex = '';
}
function applySceneTransition(inEl, outEl, tr) {
  resetLayerStyle(inEl); resetLayerStyle(outEl);
  glowVeil.style.opacity = '0';
  if (!tr?.active || !inEl) return;
  const p = Math.max(0, Math.min(1, tr.progress)), raw = Math.max(0, Math.min(1, tr.rawProgress));
  if (outEl) outEl.style.zIndex = '1';
  inEl.style.zIndex = '2';
  if (tr.type === 'crossfade') {
    inEl.style.opacity = p.toFixed(4);
    if (outEl) outEl.style.opacity = (1 - p * 0.25).toFixed(4);
  } else if (tr.type === 'zoom-push') {
    inEl.style.opacity = Math.min(1, p * 1.25).toFixed(4);
    inEl.style.transform = `scale(${(1.08 - 0.08 * p).toFixed(4)})`;
    if (outEl) { outEl.style.opacity = (1 - p).toFixed(4); outEl.style.transform = `scale(${(1 - 0.05 * p).toFixed(4)})`; }
  } else if (tr.type === 'slide-wipe') {
    const pct = ((1 - p) * 100).toFixed(3);
    inEl.style.clipPath = `inset(0 0 0 ${pct}%)`;
    inEl.style.transform = `translateX(${((1 - p) * 4).toFixed(3)}%)`;
    if (outEl) outEl.style.transform = `translateX(${(-p * 3).toFixed(3)}%)`;
  } else if (tr.type === 'glow-dissolve') {
    inEl.style.opacity = p.toFixed(4);
    const bell = Math.sin(Math.PI * raw);
    inEl.style.filter = `brightness(${(1 + bell * 0.28).toFixed(3)})`;
    if (outEl) outEl.style.filter = `brightness(${(1 + bell * 0.22).toFixed(3)})`;
    glowVeil.style.opacity = (bell * 0.72).toFixed(4);
  }
}
window.__CV_STAGE__ = {
  async prepare(timeMs) {
    const state = sampleTimelineState(timeline, timeMs), source = project.tracks.visual[state.sceneIndex];
    if (source.type === 'code-scene') await getScene({ ...source, startMs: state.scene.startMs, durationMs: state.scene.durationMs });
    if (state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0) {
      const prev = project.tracks.visual[state.sceneTransition.prevSceneIndex], prevTiming = timeline.scenes[state.sceneTransition.prevSceneIndex];
      if (prev?.type === 'code-scene') await getScene({ ...prev, startMs: prevTiming.startMs, durationMs: prevTiming.durationMs });
    }
  },
  async init(input) {
    project = input.project; timeline = buildTimeline(project); baseUrl = input.baseUrl; width = input.width; height = input.height; frames = {};
    capture.width = webcam.width = width; capture.height = webcam.height = height;
    for (const [key, url] of Object.entries(input.frames || {})) frames[key] = await loadImage(url);
    for (let i = 0; i < timeline.scenes.length; i++) if (frames[timeline.scenes[i].id]) frames[i] = frames[timeline.scenes[i].id];
    await document.fonts.ready;
    fontsSettled = true; lastSceneId = null;
    return { durationMs: timeline.totalMs };
  },
  async seek(timeMs, frameIndex, audioEnergy = 0, livePreview = false, steady = false) {
    const state = sampleTimelineState(timeline, timeMs), sourceTime = state.sourceTimeMs ?? timeMs;
    const scene = { ...project.tracks.visual[state.sceneIndex], startMs: state.scene.startMs, durationMs: state.scene.durationMs }, activeWord = drawCaptions(sourceTime, state);
    const sameScene = lastSceneId === scene.id;
    lastSceneId = scene.id;
    const tr = state.sceneTransition;
    for (const iframe of sceneFrames.values()) { iframe.style.visibility = 'hidden'; resetLayerStyle(iframe); }
    resetLayerStyle(capture); resetLayerStyle(clip); glowVeil.style.opacity = '0';
    capture.style.display = 'none'; clip.style.display = 'none';

    async function renderLayer(targetScene, targetSourceTime, targetOutputTime) {
      if (targetScene.type === 'capture-step') {
        capture.style.display = 'block';
        drawTimelineFrame(capture.getContext('2d'), timeline, frames, targetOutputTime, width, height, { showLabels: !project.tracks.captions.length });
        return capture;
      }
      if (targetScene.type === 'code-scene') {
        const iframe = await getScene(targetScene);
        const revealed = iframe.style.visibility !== 'visible';
        iframe.style.visibility = 'visible';
        if (revealed) await new Promise((resolve) => requestAnimationFrame(resolve));
        const localTime = targetSourceTime - targetScene.startMs + (targetScene.sourceOffsetMs || 0);
        await sceneCommand(iframe, 'seek', [localTime, { progress: Math.min(1, Math.max(0, localTime / (targetScene.originalDurationMs || targetScene.durationMs))), frameIndex, audioEnergy, activeWord }]);
        return iframe;
      }
      clip.style.display = 'block';
      await mediaFrame(clip, targetScene.src, (targetScene.trimStartMs || 0) + (targetSourceTime - targetScene.startMs) * (targetScene.playbackRate || 1));
      return clip;
    }

    let outEl = null;
    if (tr?.active && tr.prevSceneIndex >= 0) {
      const prevTiming = timeline.scenes[tr.prevSceneIndex];
      const prevScene = { ...project.tracks.visual[tr.prevSceneIndex], startMs: prevTiming.startMs, durationMs: prevTiming.durationMs };
      if (prevScene.type !== scene.type || prevScene.type === 'code-scene') {
        const prevSourceTime = Math.max(prevTiming.startMs, prevTiming.endMs - 1);
        outEl = await renderLayer(prevScene, prevSourceTime, prevSourceTime);
      }
    }
    const inEl = await renderLayer(scene, sourceTime, timeMs);
    applySceneTransition(inEl, outEl, tr);

    await drawWebcam(sourceTime, state);
    void document.body.offsetHeight;
    if (!fontsSettled || !steady || !sameScene) { await document.fonts.ready; fontsSettled = true; }
    await new Promise((resolve) => requestAnimationFrame(() => (livePreview || (steady && sameScene && !tr?.active)) ? resolve() : requestAnimationFrame(resolve)));
    return { sceneId: scene.id, activeWord, timeMs };
  },
  async destroy() { for (const iframe of sceneFrames.values()) { await sceneCommand(iframe, 'destroy', []); iframe.remove(); } sceneFrames.clear(); videos.clear(); },
};
