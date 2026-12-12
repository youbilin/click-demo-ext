import { buildTimeline, sampleTimelineState } from '../core/motion-engine.js';
import { drawTimelineFrame } from '../core/mp4-muxer.js';
import { balanceCaptionLines, parseNarrationMarkup } from '../core/captions.js';

let project, timeline, frames, baseUrl, width, height, runtimeMeta = {};
const visualRoot = document.getElementById('visual');
const capture = document.getElementById('capture');
const clip = document.getElementById('clip');
const webcam = document.getElementById('webcam');
const captions = document.getElementById('captions');

const glowVeil = document.createElement('div');
glowVeil.className = 'stage-glow-veil';
const fxOverlay = document.createElement('div');
fxOverlay.className = 'stage-fx-overlay';
const wipeEdge = document.createElement('div');
wipeEdge.className = 'stage-wipe-edge';

// SVG defs for directional whip-pan motion blur & organic ink-wipe mask
const svgDefs = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
svgDefs.setAttribute('class', 'stage-svg-defs');
svgDefs.innerHTML = `
  <defs>
    <filter id="cv-whip-blur" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur id="cv-whip-blur-node" in="SourceGraphic" stdDeviation="0,0" />
    </filter>
    <clipPath id="cv-slats-clip" clipPathUnits="objectBoundingBox"></clipPath>
    <clipPath id="cv-grid-clip" clipPathUnits="objectBoundingBox"></clipPath>
    <clipPath id="cv-ink-clip" clipPathUnits="objectBoundingBox">
      <path id="cv-ink-path" d="M 0 0 L 1 0 L 1 1 L 0 1 Z" />
    </clipPath>
  </defs>
`;
visualRoot.append(svgDefs, glowVeil, fxOverlay, wipeEdge);

const sceneFrames = new Map();
const sceneAnchors = new Map();
const videos = new Map();
const commands = new Map();
let commandId = 0;
let lastSceneId = null;
let fontsSettled = false;

const loadImage = (src) => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('Captured frame cannot be decoded.'));
  image.src = src;
});
const assetUrl = (src) => src?.startsWith('data:') ? src : `${baseUrl}asset/${src}`;

window.addEventListener('message', (event) => {
  if (event.data?.type !== 'cv-scene-result') return;
  const request = commands.get(event.data.id);
  if (!request || request.source !== event.source) return;
  commands.delete(event.data.id);
  clearTimeout(request.timer);
  if (event.data.ok) request.resolve(event.data.data);
  else request.reject(new Error(event.data.error));
});

function sceneCommand(iframe, action, args, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const id = ++commandId;
    const timer = setTimeout(() => {
      commands.delete(id);
      reject(new Error(`Scene ${action} exceeded ${timeoutMs}ms.`));
    }, timeoutMs);
    commands.set(id, { source: iframe.contentWindow, resolve, reject, timer });
    iframe.contentWindow.postMessage({ type: 'cv-scene-command', id, action, args }, '*');
  });
}

/* --------------------- Contract v2 Context Builders --------------------- */

function resolveMusicMeta() {
  const score = project?.tracks?.audio?.score;
  const styleMusic = runtimeMeta?.style?.music;
  const bgm = (project?.tracks?.audio?.bgm || []).find((b) => !b.muted);
  const bpm = Number(runtimeMeta?.music?.bpm || score?.bpm || bgm?.bpm || styleMusic?.bpm || 104);
  const offsetMs = Number(runtimeMeta?.music?.offsetMs || bgm?.beatOffsetMs || 0);
  const key = runtimeMeta?.music?.key || score?.key || styleMusic?.key || 'Dm';
  return {
    bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : 104,
    beatDurationMs: 60000 / (Number.isFinite(bpm) && bpm > 0 ? bpm : 104),
    offsetMs: Number.isFinite(offsetMs) ? offsetMs : 0,
    key,
  };
}

function buildSceneNarration(scene) {
  const blocks = (project?.script?.blocks || []).filter((b) => b.sceneId === scene.id);
  const rawText = blocks.map((b) => b.text).filter(Boolean).join(' ');
  const parsed = parseNarrationMarkup(rawText);
  const sceneStart = Number(scene.startMs) || 0;
  const sceneEnd = sceneStart + (Number(scene.durationMs) || 0) + (Number(scene.holdMs) || 0);

  // Collect scene-local caption words
  const words = [];
  for (const cap of project?.tracks?.captions || []) {
    if (cap.sceneId && cap.sceneId !== scene.id) continue;
    if (!cap.sceneId && (cap.endMs <= sceneStart || cap.startMs >= sceneEnd)) continue;
    for (const w of cap.words || []) {
      words.push({
        word: w.word,
        startMs: Math.max(0, Math.round(w.startMs - sceneStart)),
        endMs: Math.max(0, Math.round(w.endMs - sceneStart)),
        emphasis: Boolean(w.emphasis),
      });
    }
  }

  // Collect resolved cues from blocks or voiceovers
  const cues = [];
  const cuesById = {};
  for (const block of blocks) {
    for (const c of block.resolvedCues || []) {
      if (c?.id && Number.isFinite(Number(c.atMs))) {
        const entry = { id: c.id, atMs: Math.max(0, Math.round(Number(c.atMs))), wordIndex: c.wordIndex ?? 0, word: c.word || '' };
        cues.push(entry);
        cuesById[entry.id] = entry.atMs;
      }
    }
  }
  if (!cues.length) {
    const voices = (project?.tracks?.audio?.voiceovers || []).filter((v) => v.sceneId === scene.id);
    for (const v of voices) {
      const voOffset = Math.max(0, (Number(v.startMs) || sceneStart) - sceneStart);
      for (const c of v.cues || []) {
        if (c?.id && Number.isFinite(Number(c.sceneAtMs ?? c.atMs))) {
          const atMs = Math.max(0, Math.round(Number(c.sceneAtMs ?? (voOffset + Number(c.atMs)))));
          cues.push({ id: c.id, atMs, wordIndex: c.wordIndex ?? 0, word: c.word || '' });
          cuesById[c.id] = atMs;
        }
      }
    }
  }

  return { text: parsed.plainText, words, cues, cuesById };
}

function buildChapterMeta(scene, sceneIndex) {
  const scenes = timeline?.scenes || [];
  const total = Math.max(1, scenes.length);
  const chapterIds = [];
  for (const s of scenes) {
    const cid = s.chapterId || s.id;
    if (!chapterIds.includes(cid)) chapterIds.push(cid);
  }
  const cid = scene.chapterId || scene.id;
  const chIdx = Math.max(0, chapterIds.indexOf(cid));
  const totalMs = Math.max(1, timeline?.sourceTotalMs || timeline?.totalMs || 1);
  return {
    id: cid,
    title: scene.chapterTitle || scene.props?.kicker || scene.label || '',
    index: chIdx,
    total: chapterIds.length,
    sceneIndex,
    totalScenes: total,
    progressStart: (scene.startMs || 0) / totalMs,
    progressEnd: ((scene.endMs || ((scene.startMs || 0) + (scene.durationMs || 0))) / totalMs),
  };
}

function resolveGroundVariant(scene, sceneIndex) {
  if (scene.groundVariant && scene.groundVariant !== 'auto') return scene.groundVariant;
  const rotation = runtimeMeta?.style?.groundRotation;
  if (Array.isArray(rotation) && rotation.length) {
    return rotation[sceneIndex % rotation.length];
  }
  return 'primary';
}

function resolveStyleForGround(groundVariant) {
  const baseStyle = runtimeMeta?.style || null;
  if (!baseStyle) return null;
  const g = baseStyle.grounds?.[groundVariant] || baseStyle.grounds?.primary;
  if (!g) return baseStyle;
  const cssVars = {
    ...(baseStyle.cssVars || {}),
    '--cv-bg': g.bg,
    '--cv-surface': g.surface,
    '--cv-ink': g.ink,
    '--cv-muted': g.muted,
    '--cv-accent': g.accent,
    '--cv-line': g.line,
    ...(g.danger ? { '--cv-danger': g.danger } : {}),
    ...(g.mark ? { '--cv-mark': g.mark } : {}),
  };
  return { ...baseStyle, activeGround: g, groundVariant, cssVars };
}

function buildSceneContextV2(scene, sceneIndex) {
  const hasCaptions = (project?.tracks?.captions || []).length > 0;
  const captionPos = timeline?.director?.captionStyle?.position || 'bottom-center';
  const topMode = captionPos.startsWith('top');
  const groundVariant = resolveGroundVariant(scene, sceneIndex);
  const narration = buildSceneNarration(scene);
  return {
    // v1 fields
    width,
    height,
    fps: project.canvas.fps,
    durationMs: scene.originalDurationMs || scene.durationMs,
    theme: scene.theme || project.canvas.theme,
    assetsBaseUrl: `${baseUrl}asset/${scene.assetsBase || `scenes/${scene.id}/assets/`}`,
    // v2 fields
    contractVersion: 2,
    sceneId: scene.id,
    sceneIndex,
    totalScenes: timeline?.scenes?.length || project.tracks.visual.length,
    groundVariant,
    style: resolveStyleForGround(groundVariant),
    chapter: buildChapterMeta(scene, sceneIndex),
    narration,
    music: resolveMusicMeta(),
    safeZones: {
      captionBottomFraction: hasCaptions && !topMode ? 0.18 : 0,
      captionTopFraction: hasCaptions && topMode ? 0.14 : 0,
      hudMarginPx: Math.round(Math.min(width, height) * 0.032),
    },
    renderTier: runtimeMeta?.renderTier || 'master',
    gpuAccelerated: Boolean(runtimeMeta?.gpuAccelerated),
  };
}

function buildFrameStateV2(scene, context, localTime, globalTimeMs, frameIndex, audioEnergy, activeWord, transitionRole, transitionProgress) {
  const dur = Math.max(1, context.durationMs || scene.durationMs || 4000);
  const progress = Math.min(1, Math.max(0, localTime / dur));
  const music = context.music || { bpm: 104, beatDurationMs: 576.92, offsetMs: 0 };
  const beatFloat = Math.max(0, (globalTimeMs - (music.offsetMs || 0)) / Math.max(1, music.beatDurationMs));
  const beatIndex = Math.floor(beatFloat);
  const beatPhase = beatFloat - beatIndex;

  let activeWordIndex = -1;
  let activeWordEmphasis = false;
  const words = context.narration?.words || [];
  for (let i = 0; i < words.length; i += 1) {
    if (localTime >= words[i].startMs && localTime < words[i].endMs) {
      activeWordIndex = i;
      activeWordEmphasis = Boolean(words[i].emphasis);
      break;
    }
  }

  let activeCueId = null;
  for (const cue of context.narration?.cues || []) {
    if (localTime >= cue.atMs) activeCueId = cue.id;
  }

  const enterEnd = Math.min(dur * 0.18, 650);
  const exitStart = Math.max(enterEnd, dur - Math.min(dur * 0.14, 420));
  const phase = localTime < enterEnd ? 'enter' : localTime >= exitStart ? 'exit' : 'main';

  return {
    progress,
    frameIndex,
    audioEnergy,
    activeWord,
    audioPeak: Math.min(1, audioEnergy * 1.18),
    beatPhase,
    beatIndex,
    activeWordIndex,
    activeWordEmphasis,
    activeCueId,
    phase,
    transitionRole: transitionRole || 'none',
    transitionProgress: transitionRole && transitionRole !== 'none' ? Math.max(0, Math.min(1, transitionProgress || 0)) : 0,
  };
}

async function getScene(scene, sceneIndex) {
  let entry = sceneFrames.get(scene.id);
  if (!entry) {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.style.visibility = 'hidden';
    const ready = new Promise((resolve, reject) => {
      iframe.onload = resolve;
      iframe.onerror = () => reject(new Error('Scene page failed to load.'));
    });
    iframe.src = `${baseUrl}scene/${scene.id}`;
    visualRoot.append(iframe);
    await ready;
    const context = buildSceneContextV2(scene, sceneIndex);
    await sceneCommand(iframe, 'init', [scene.props || {}, context], 10000);
    entry = { iframe, context };
    sceneFrames.set(scene.id, entry);
    if (sceneFrames.size > 3) {
      const [oldId, old] = sceneFrames.entries().next().value;
      await sceneCommand(old.iframe, 'destroy', []).catch(() => {});
      old.iframe.remove();
      sceneFrames.delete(oldId);
      sceneAnchors.delete(oldId);
    }
  }
  return entry;
}

async function mediaFrame(video, src, timeMs) {
  if (video.dataset.src !== src) {
    video.dataset.src = src;
    const ready = new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error('Video asset cannot be decoded.'));
    });
    video.src = assetUrl(src);
    video.load();
    await ready;
  }
  const target = Math.max(0, Math.min((video.duration || 0) - 0.001, timeMs / 1000));
  if (Math.abs(video.currentTime - target) > 0.0002) {
    const ready = new Promise((resolve) => { video.onseeked = resolve; });
    video.currentTime = target;
    await ready;
  }
  return video;
}

function intersection(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
    * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

async function drawWebcam(timeMs, state) {
  const ctx = webcam.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  for (const track of project.tracks.webcam || []) {
    if (track.hidden || timeMs < track.startMs || timeMs >= track.endMs) continue;
    let video = videos.get(track.id);
    if (!video) {
      video = document.createElement('video');
      video.muted = true;
      video.preload = 'auto';
      videos.set(track.id, video);
    }
    await mediaFrame(video, track.src, (track.trimStartMs || 0) + timeMs - track.startMs);
    const layout = {
      defaultCorner: 'bottom-right',
      sizeFraction: 0.22,
      autoDodgeTarget: true,
      ...track.layout,
      ...track.layout?.overrides?.find((item) => timeMs >= item.startMs && timeMs < item.endMs),
    };
    const size = Math.min(width, height) * layout.sizeFraction;
    const pad = Math.min(width, height) * 0.035;
    const boxes = [
      { x: pad, y: pad },
      { x: width - size - pad, y: pad },
      { x: pad, y: height - size - pad },
      { x: width - size - pad, y: height - size - pad },
    ].map((box) => ({ ...box, w: size, h: size }));
    const names = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    let box = boxes[Math.max(0, names.indexOf(layout.defaultCorner))];
    if (layout.mode === 'full-screen') box = { x: 0, y: 0, w: width, h: height };
    else if (layout.mode === 'split-left' || layout.mode === 'split-right') {
      box = { x: layout.mode === 'split-right' ? width * 0.55 : 0, y: 0, w: width * 0.45, h: height };
    } else if (layout.autoDodgeTarget && state.targetRectStage) {
      const target = state.targetRectStage;
      const avoid = { x: target.x * width, y: target.y * height, w: target.w * width, h: target.h * height };
      if (intersection(box, avoid) > 0) {
        box = boxes.reduce((best, item) => intersection(item, avoid) < intersection(best, avoid) ? item : best, box);
      }
    }
    ctx.save();
    ctx.beginPath();
    if (track.mask === 'circle' && box.w === box.h) ctx.arc(box.x + box.w / 2, box.y + box.h / 2, box.w / 2, 0, Math.PI * 2);
    else ctx.roundRect(box.x, box.y, box.w, box.h, track.radiusPx ?? 24);
    ctx.clip();
    const scale = Math.max(box.w / video.videoWidth, box.h / video.videoHeight);
    const w = video.videoWidth * scale;
    const h = video.videoHeight * scale;
    ctx.drawImage(video, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
    ctx.restore();
  }
}

function drawCaptions(timeMs, state) {
  captions.replaceChildren();
  const cue = (project.tracks.captions || []).find((item) => timeMs >= item.startMs && timeMs < item.endMs);
  if (!cue) return null;
  const smooth = (x) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };
  const style = timeline.director.captionStyle;
  const tpl = style.template || 'apple-glass';
  const isEditorial = tpl === 'editorial-serif' || tpl === 'editorial-kai';
  const block = document.createElement('div');
  block.className = `caption-cue caption-${tpl}`;
  block.style.fontSize = `${style.fontSize * width / 1920}px`;
  if (tpl === 'editorial-kai') {
    block.style.fontFamily = "'KaiTi', 'STKaiti', 'Kaiti SC', 'Noto Serif SC', serif";
  } else if (tpl === 'editorial-serif') {
    block.style.fontFamily = "'Noto Serif SC', 'STSong', 'SimSun', Georgia, serif";
  } else {
    block.style.fontFamily = style.fontFamily || "'Inter', 'Noto Sans SC', sans-serif";
  }
  const lightGround = runtimeMeta?.style?.captureSkin?.light && !['contrast'].includes(project.tracks.visual[state.sceneIndex]?.groundVariant);
  if (tpl === 'minimal-outline') {
    block.style.background = 'transparent';
  } else if (isEditorial) {
    block.style.background = lightGround ? 'rgba(28, 33, 29, 0.86)' : 'rgba(12, 16, 24, 0.82)';
  } else if (tpl === 'apple-glass') {
    block.style.background = 'rgba(13, 18, 30, 0.78)';
  } else {
    block.style.background = 'rgba(11, 17, 35, 0.86)';
  }
  const showTop = style.position.startsWith('top') || (style.autoAvoidTarget && state.targetRectStage?.y > 0.68);
  captions.style.top = showTop ? '6.5%' : '';
  captions.style.bottom = showTop ? '' : '6.2%';
  let activeWord = null;
  const accent = style.accentColor || runtimeMeta?.style?.caption?.accentColor || '#f5b841';
  const lines = balanceCaptionLines(cue.words || [], 22);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const lineWords = lines[lineIdx];
    const lineEl = document.createElement('span');
    lineEl.className = 'caption-line';
    for (let index = 0; index < lineWords.length; index += 1) {
      const word = lineWords[index];
      const span = document.createElement('span');
      span.className = `caption-word${word.emphasis ? ' emphasis' : ''}`;
      let displayWord = String(word.word || '');
      // Strip dangling trailing comma/semicolon on the very last token of the cue for crisp broadcast look
      if (lineIdx === lines.length - 1 && index === lineWords.length - 1) {
        displayWord = displayWord.replace(/[，、；,;]+$/u, '');
      }
      const prevWord = index > 0 ? String(lineWords[index - 1]?.word || '') : '';
      const needSpace = index > 0
        && !/\p{Script=Han}/u.test(displayWord + prevWord)
        && !/[-/(\[「『【]$/.test(prevWord)
        && !/^[-/)\]」』】，。！？、；：,.!?;:]/.test(displayWord);
      span.textContent = `${needSpace ? ' ' : ''}${displayWord}`;
      const spanMs = Math.max(1, word.endMs - word.startMs);
      const rawP = (timeMs - word.startMs) / spanMs;
      const active = rawP >= 0 && rawP < 1;

      // Smooth, rock-steady cinema typography: ZERO robotic per-word bounce/scale jitter!
      if (isEditorial || tpl === 'minimal-outline') {
        span.style.color = word.emphasis ? accent : '#f8f6f0';
      } else {
        // Gentle progressive luminance glide (no jumping up/down!)
        const progressEase = smooth((timeMs - (word.startMs - 80)) / (spanMs + 140));
        if (word.emphasis) {
          span.style.color = accent;
        } else {
          const alpha = 0.74 + 0.26 * progressEase;
          span.style.color = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        }
      }
      if (active) activeWord = word.word;
      lineEl.append(span);
    }
    block.append(lineEl);
  }
  if (!cue.words?.length) block.textContent = cue.text;
  if (tpl === 'dual-lang' && cue.translation) {
    const translation = document.createElement('span');
    translation.className = 'caption-translation';
    translation.textContent = cue.translation;
    block.append(translation);
  }
  const inP = smooth((timeMs - cue.startMs) / 200);
  const outP = smooth((cue.endMs - timeMs) / 180);
  block.style.opacity = (inP * outP).toFixed(4);
  block.style.transform = `translateY(${((1 - inP) * 4).toFixed(2)}px)`;
  captions.append(block);
  return activeWord;
}

/* --------------------- 11+ Cinematic Transition Engine --------------------- */

function resetLayerStyle(el) {
  if (!el) return;
  el.style.opacity = '';
  el.style.transform = '';
  el.style.transformOrigin = '';
  el.style.clipPath = '';
  el.style.filter = '';
  el.style.zIndex = '';
}

function updateSlatsClip(p, count = 7) {
  const clipEl = svgDefs.querySelector('#cv-slats-clip');
  const rects = [];
  const w = 1 / count;
  for (let i = 0; i < count; i += 1) {
    const delay = (i / count) * 0.42;
    const local = Math.max(0, Math.min(1, (p - delay) / (1 - 0.42)));
    const eased = local * local * (3 - 2 * local);
    const rw = w * eased + 0.002;
    rects.push(`<rect x="${(i * w).toFixed(4)}" y="0" width="${rw.toFixed(4)}" height="1" />`);
  }
  clipEl.innerHTML = rects.join('');
}

function updateGridClip(p, cols = 6, rows = 4) {
  const clipEl = svgDefs.querySelector('#cv-grid-clip');
  const rects = [];
  const cw = 1 / cols;
  const ch = 1 / rows;
  const maxDiag = cols + rows - 2;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const diag = (r + c) / maxDiag;
      const delay = diag * 0.48;
      const local = Math.max(0, Math.min(1, (p - delay) / (1 - 0.48)));
      if (local <= 0.005) continue;
      const eased = local * local * (3 - 2 * local);
      const rw = cw * eased + 0.002;
      const rh = ch * eased + 0.002;
      const ox = c * cw + (cw - rw) / 2;
      const oy = r * ch + (ch - rh) / 2;
      rects.push(`<rect x="${ox.toFixed(4)}" y="${oy.toFixed(4)}" width="${rw.toFixed(4)}" height="${rh.toFixed(4)}" />`);
    }
  }
  clipEl.innerHTML = rects.join('');
}

function updateInkWipeClip(p, direction = 'left') {
  const pathEl = svgDefs.querySelector('#cv-ink-path');
  const edge = p * 1.18;
  const steps = 14;
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const y = i / steps;
    const wave = Math.sin(i * 2.1 + 0.7) * 0.045 + Math.cos(i * 3.7) * 0.025;
    const x = Math.max(0, Math.min(1, edge + wave * Math.sin(Math.PI * p)));
    pts.push(`${x.toFixed(4)} ${y.toFixed(4)}`);
  }
  if (direction === 'right') {
    const rev = [];
    for (let i = 0; i <= steps; i += 1) {
      const y = i / steps;
      const wave = Math.sin(i * 2.1 + 0.7) * 0.045 + Math.cos(i * 3.7) * 0.025;
      const x = Math.max(0, Math.min(1, 1 - edge + wave * Math.sin(Math.PI * p)));
      rev.push(`${x.toFixed(4)} ${y.toFixed(4)}`);
    }
    pathEl.setAttribute('d', `M 1 0 L ${rev[0]} ${rev.map((pt) => `L ${pt}`).join(' ')} L 1 1 Z`);
  } else {
    pathEl.setAttribute('d', `M 0 0 L ${pts[0]} ${pts.map((pt) => `L ${pt}`).join(' ')} L 0 1 Z`);
  }
}

function applySceneTransition(inEl, outEl, tr, prevAnchor = null) {
  resetLayerStyle(inEl);
  resetLayerStyle(outEl);
  glowVeil.style.opacity = '0';
  fxOverlay.style.opacity = '0';
  fxOverlay.style.background = '';
  wipeEdge.style.opacity = '0';

  if (!tr?.active || !inEl) return;
  const p = Math.max(0, Math.min(1, tr.progress));
  const raw = Math.max(0, Math.min(1, tr.rawProgress));
  const dir = tr.direction || 'left';
  const anchor = prevAnchor || { cx: 0.5, cy: 0.5, x: 0.35, y: 0.35, w: 0.3, h: 0.3 };

  if (outEl) outEl.style.zIndex = '1';
  inEl.style.zIndex = '2';

  if (tr.type === 'crossfade') {
    inEl.style.opacity = p.toFixed(4);
    if (outEl) outEl.style.opacity = (1 - p * 0.25).toFixed(4);
  } else if (tr.type === 'zoom-push') {
    inEl.style.opacity = Math.min(1, p * 1.25).toFixed(4);
    inEl.style.transform = `scale(${(1.08 - 0.08 * p).toFixed(4)})`;
    if (outEl) {
      outEl.style.opacity = (1 - p).toFixed(4);
      outEl.style.transform = `scale(${(1 - 0.05 * p).toFixed(4)})`;
    }
  } else if (tr.type === 'zoom-through') {
    // Punch smoothly through the outgoing scene's focusAnchor into the incoming scene
    const ox = `${(anchor.cx * 100).toFixed(2)}%`;
    const oy = `${(anchor.cy * 100).toFixed(2)}%`;
    if (outEl) {
      outEl.style.transformOrigin = `${ox} ${oy}`;
      const outScale = 1 + (p * p) * 2.25;
      outEl.style.transform = `scale(${outScale.toFixed(4)})`;
      outEl.style.opacity = Math.max(0, 1 - Math.max(0, (p - 0.35) / 0.55)).toFixed(4);
    }
    const inP = Math.max(0, Math.min(1, (p - 0.18) / 0.82));
    const inEased = 1 - (1 - inP) ** 3;
    inEl.style.transformOrigin = '50% 50%';
    inEl.style.transform = `scale(${(0.84 + 0.16 * inEased).toFixed(4)})`;
    inEl.style.opacity = Math.min(1, inP * 1.45).toFixed(4);
  } else if (tr.type === 'iris') {
    // Radial iris bloom centered on the outgoing focusAnchor
    const cxPct = (anchor.cx * 100).toFixed(2);
    const cyPct = (anchor.cy * 100).toFixed(2);
    const maxR = Math.hypot(Math.max(anchor.cx, 1 - anchor.cx), Math.max(anchor.cy, 1 - anchor.cy)) * 115;
    const rad = (p * maxR).toFixed(2);
    inEl.style.clipPath = `circle(${rad}% at ${cxPct}% ${cyPct}%)`;
    inEl.style.transform = `scale(${(1.04 - 0.04 * p).toFixed(4)})`;
    const bell = Math.sin(Math.PI * raw);
    fxOverlay.style.opacity = (bell * 0.45).toFixed(3);
    fxOverlay.style.background = `radial-gradient(circle at ${cxPct}% ${cyPct}%, transparent ${Math.max(0, Number(rad) - 3).toFixed(1)}%, rgba(125,211,252,0.55) ${rad}%, transparent ${(Number(rad) + 4).toFixed(1)}%)`;
  } else if (tr.type === 'whip-pan') {
    const signX = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
    const signY = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
    const blurAmt = Math.sin(Math.PI * raw) * 26;
    const blurNode = svgDefs.querySelector('#cv-whip-blur-node');
    blurNode.setAttribute('stdDeviation', `${(Math.abs(signX) * blurAmt).toFixed(1)},${(Math.abs(signY) * blurAmt).toFixed(1)}`);
    const inX = -signX * (1 - p) * 100;
    const inY = -signY * (1 - p) * 100;
    const outX = signX * p * 100;
    const outY = signY * p * 100;
    inEl.style.transform = `translate3d(${inX.toFixed(2)}%, ${inY.toFixed(2)}%, 0)`;
    if (blurAmt > 0.8) inEl.style.filter = 'url(#cv-whip-blur)';
    if (outEl) {
      outEl.style.transform = `translate3d(${outX.toFixed(2)}%, ${outY.toFixed(2)}%, 0)`;
      if (blurAmt > 0.8) outEl.style.filter = 'url(#cv-whip-blur)';
    }
  } else if (tr.type === 'slats') {
    updateSlatsClip(p, 7);
    inEl.style.clipPath = 'url(#cv-slats-clip)';
    inEl.style.transform = `translateX(${((1 - p) * 2.5).toFixed(2)}%)`;
  } else if (tr.type === 'grid') {
    updateGridClip(p, 6, 4);
    inEl.style.clipPath = 'url(#cv-grid-clip)';
    if (outEl) outEl.style.opacity = (1 - p * 0.2).toFixed(4);
  } else if (tr.type === 'push') {
    const signX = dir === 'right' ? 1 : dir === 'left' ? -1 : 0;
    const signY = dir === 'down' ? 1 : dir === 'up' ? -1 : 0;
    const depth = Math.sin(Math.PI * raw) * 0.035;
    inEl.style.transform = `translate3d(${(-signX * (1 - p) * 100).toFixed(2)}%, ${(-signY * (1 - p) * 100).toFixed(2)}%, 0) scale(${(1 - depth).toFixed(4)})`;
    if (outEl) {
      outEl.style.transform = `translate3d(${(signX * p * 100).toFixed(2)}%, ${(signY * p * 100).toFixed(2)}%, 0) scale(${(1 - depth).toFixed(4)})`;
    }
  } else if (tr.type === 'slide-wipe') {
    const pct = ((1 - p) * 100).toFixed(3);
    inEl.style.clipPath = dir === 'right'
      ? `inset(0 ${pct}% 0 0)`
      : dir === 'up'
        ? `inset(${pct}% 0 0 0)`
        : dir === 'down'
          ? `inset(0 0 ${pct}% 0)`
          : `inset(0 0 0 ${pct}%)`;
    inEl.style.transform = `translateX(${((1 - p) * (dir === 'right' ? -4 : 4)).toFixed(3)}%)`;
    if (outEl) outEl.style.transform = `translateX(${(p * (dir === 'right' ? 3 : -3)).toFixed(3)}%)`;
    if (dir === 'left' || dir === 'right') {
      wipeEdge.style.opacity = Math.sin(Math.PI * raw).toFixed(3);
      wipeEdge.style.left = dir === 'right' ? `${(p * 100).toFixed(2)}%` : `${((1 - p) * 100).toFixed(2)}%`;
    }
  } else if (tr.type === 'ink-wipe') {
    updateInkWipeClip(p, dir);
    inEl.style.clipPath = 'url(#cv-ink-clip)';
    if (outEl) outEl.style.opacity = (1 - Math.max(0, (p - 0.7) / 0.3) * 0.4).toFixed(4);
  } else if (tr.type === 'glitch-cut') {
    const bell = Math.sin(Math.PI * raw);
    const step = Math.floor(raw * 6);
    const jitterX = (((step * 37) % 11) - 5) * 0.7 * bell;
    const showNew = raw >= 0.42;
    inEl.style.opacity = showNew ? '1' : (raw > 0.22 && step % 2 === 0 ? '0.85' : '0');
    inEl.style.transform = `translateX(${jitterX.toFixed(2)}%) skewX(${(jitterX * 0.4).toFixed(2)}deg)`;
    inEl.style.filter = `contrast(${(1 + bell * 0.35).toFixed(2)}) saturate(${(1 + bell * 0.4).toFixed(2)})`;
    if (outEl) {
      outEl.style.opacity = showNew ? '0' : '1';
      outEl.style.transform = `translateX(${(-jitterX * 1.2).toFixed(2)}%)`;
    }
    fxOverlay.style.opacity = (bell * 0.38).toFixed(3);
    fxOverlay.style.background = `repeating-linear-gradient(0deg, rgba(56,189,248,0.22) 0 3px, transparent 3px 14px, rgba(244,63,94,0.18) 14px 16px, transparent 16px 28px)`;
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
    const state = sampleTimelineState(timeline, timeMs);
    const source = project.tracks.visual[state.sceneIndex];
    if (source.type === 'code-scene') {
      await getScene({ ...source, startMs: state.scene.startMs, durationMs: state.scene.durationMs }, state.sceneIndex);
    }
    if (state.sceneTransition?.active && state.sceneTransition.prevSceneIndex >= 0) {
      const prevIdx = state.sceneTransition.prevSceneIndex;
      const prev = project.tracks.visual[prevIdx];
      const prevTiming = timeline.scenes[prevIdx];
      if (prev?.type === 'code-scene') {
        await getScene({ ...prev, startMs: prevTiming.startMs, durationMs: prevTiming.durationMs }, prevIdx);
      }
    }
  },

  async init(input) {
    project = input.project;
    timeline = buildTimeline(project);
    baseUrl = input.baseUrl;
    width = input.width;
    height = input.height;
    runtimeMeta = input.runtimeMeta || {};
    frames = {};
    capture.width = webcam.width = width;
    capture.height = webcam.height = height;
    for (const [key, url] of Object.entries(input.frames || {})) frames[key] = await loadImage(url);
    for (let i = 0; i < timeline.scenes.length; i += 1) {
      if (frames[timeline.scenes[i].id]) frames[i] = frames[timeline.scenes[i].id];
    }
    await document.fonts.ready;
    fontsSettled = true;
    lastSceneId = null;
    return { durationMs: timeline.totalMs };
  },

  async seek(timeMs, frameIndex, audioEnergy = 0, livePreview = false, steady = false) {
    const state = sampleTimelineState(timeline, timeMs);
    const sourceTime = state.sourceTimeMs ?? timeMs;
    const sceneIndex = state.sceneIndex;
    const scene = { ...project.tracks.visual[sceneIndex], startMs: state.scene.startMs, durationMs: state.scene.durationMs };
    const activeWord = drawCaptions(sourceTime, state);
    const sameScene = lastSceneId === scene.id;
    lastSceneId = scene.id;
    const tr = state.sceneTransition;

    for (const entry of sceneFrames.values()) {
      entry.iframe.style.visibility = 'hidden';
      resetLayerStyle(entry.iframe);
    }
    resetLayerStyle(capture);
    resetLayerStyle(clip);
    glowVeil.style.opacity = '0';
    fxOverlay.style.opacity = '0';
    wipeEdge.style.opacity = '0';
    capture.style.display = 'none';
    clip.style.display = 'none';

    async function renderLayer(targetScene, targetIdx, targetSourceTime, targetOutputTime, transitionRole = 'none', transitionProgress = 0) {
      if (targetScene.type === 'capture-step') {
        capture.style.display = 'block';
        drawTimelineFrame(capture.getContext('2d'), timeline, frames, targetOutputTime, width, height, { showLabels: !project.tracks.captions.length });
        return capture;
      }
      if (targetScene.type === 'code-scene') {
        const entry = await getScene(targetScene, targetIdx);
        const { iframe, context } = entry;
        const revealed = iframe.style.visibility !== 'visible';
        iframe.style.visibility = 'visible';
        if (revealed) await new Promise((resolve) => requestAnimationFrame(resolve));
        const localTime = Math.max(0, targetSourceTime - targetScene.startMs + (targetScene.sourceOffsetMs || 0));
        const frameState = buildFrameStateV2(targetScene, context, localTime, targetSourceTime, frameIndex, audioEnergy, activeWord, transitionRole, transitionProgress);
        const seekData = await sceneCommand(iframe, 'seek', [localTime, frameState]);
        if (seekData?.focusAnchor) sceneAnchors.set(targetScene.id, seekData.focusAnchor);
        return iframe;
      }
      clip.style.display = 'block';
      await mediaFrame(clip, targetScene.src, (targetScene.trimStartMs || 0) + (targetSourceTime - targetScene.startMs) * (targetScene.playbackRate || 1));
      return clip;
    }

    let outEl = null;
    let prevAnchor = null;
    if (tr?.active && tr.prevSceneIndex >= 0) {
      const prevIdx = tr.prevSceneIndex;
      const prevTiming = timeline.scenes[prevIdx];
      const prevScene = { ...project.tracks.visual[prevIdx], startMs: prevTiming.startMs, durationMs: prevTiming.durationMs };
      if (prevScene.type !== scene.type || prevScene.type === 'code-scene') {
        // Dynamic exiting: advance prev scene with transitionRole='exiting' (except zoom-through which locks anchor frame)
        const prevDur = prevTiming.endMs - prevTiming.startMs;
        const prevSourceTime = tr.type === 'zoom-through'
          ? Math.max(prevTiming.startMs, prevTiming.endMs - 1)
          : prevTiming.startMs + Math.min(prevDur - 1, Math.max(0, prevDur - tr.durationMs * (1 - tr.rawProgress)));
        outEl = await renderLayer(prevScene, prevIdx, prevSourceTime, prevSourceTime, 'exiting', tr.progress);
        prevAnchor = sceneAnchors.get(prevScene.id) || (prevScene.target ? {
          cx: prevScene.target.nx ?? 0.5,
          cy: prevScene.target.ny ?? 0.5,
          x: prevScene.target.nRect?.x ?? 0.35,
          y: prevScene.target.nRect?.y ?? 0.35,
          w: prevScene.target.nRect?.w ?? 0.3,
          h: prevScene.target.nRect?.h ?? 0.3,
        } : null);
      }
    }

    const inRole = tr?.active ? 'entering' : 'none';
    const inEl = await renderLayer(scene, sceneIndex, sourceTime, timeMs, inRole, tr?.active ? tr.progress : 0);
    applySceneTransition(inEl, outEl, tr, prevAnchor);

    await drawWebcam(sourceTime, state);
    void document.body.offsetHeight;
    if (!fontsSettled || !steady || !sameScene) {
      await document.fonts.ready;
      fontsSettled = true;
    }
    await new Promise((resolve) => requestAnimationFrame(() => (livePreview || (steady && sameScene && !tr?.active)) ? resolve() : requestAnimationFrame(resolve)));
    return {
      sceneId: scene.id,
      activeWord,
      timeMs,
      focusAnchor: sceneAnchors.get(scene.id) || null,
    };
  },

  async collectTelemetry(sceneId, opts = {}) {
    const targetId = sceneId || lastSceneId;
    const entry = sceneFrames.get(targetId);
    if (!entry) return null;
    return sceneCommand(entry.iframe, 'telemetry', [opts], 3000);
  },

  async destroy() {
    for (const entry of sceneFrames.values()) {
      await sceneCommand(entry.iframe, 'destroy', []).catch(() => {});
      entry.iframe.remove();
    }
    sceneFrames.clear();
    sceneAnchors.clear();
    videos.clear();
  },
};
